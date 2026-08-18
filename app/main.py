from fastapi import FastAPI, HTTPException, Request
from fastapi.templating import Jinja2Templates
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from pathlib import Path
import requests
import logging
from typing import List, Dict, Any
from datetime import datetime

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = FastAPI(title="Painel Display - Hospital")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

BASE_DIR = Path(__file__).resolve().parent.parent
TEMPLATES_DIR = BASE_DIR / "templates"
STATIC_DIR = BASE_DIR / "static"

templates = Jinja2Templates(directory=str(TEMPLATES_DIR))

if STATIC_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
else:
    logger.warning(f"Pasta static não encontrada em: {STATIC_DIR}")

API_URL = "http://10.10.29.90:8000/beds/status"
API_TIMEOUT = 3


def primeiro_valor(item: Dict[str, Any], campos: List[str], padrao: str = "") -> str:
    for campo in campos:
        valor = item.get(campo)
        if valor is not None and str(valor).strip():
            return str(valor).strip()
    return padrao


def status_do_item(item: Dict[str, Any]) -> str:
    # O bloqueio operacional sempre prevalece sobre o último evento. A origem
    # pode manter, por exemplo, last_event_type="APTO" em um leito que depois
    # foi bloqueado por outro campo.
    blocked = item.get("blocked")
    if isinstance(blocked, bool) and blocked:
        return "BLOQUEADO"

    if isinstance(blocked, str) and blocked.strip().lower() in {"true", "1", "sim", "s", "yes"}:
        return "BLOQUEADO"

    valor = primeiro_valor(item, ["last_event_type", "status", "situacao"], "").strip()
    if valor:
        return valor.upper()

    # Sem evento registrado ainda ("Sem Status"): não deve ser tratado
    # como disponível. Só entra na fila do painel quando alguém
    # registrar um evento real (ex: "apto" ou "desocupado").
    return ""

def eh_numero_quarto(valor: str) -> bool:
    if not valor:
        return False

    valor_limpo = valor.replace(".", "").replace("-", "").replace(" ", "")
    return valor_limpo.isdigit()


@app.get("/")
async def painel(request: Request):
    return templates.TemplateResponse(
        request=request,
        name="painel_display.html",
        context={"title": "Painel de Leitos - Hospital"},
    )


@app.get("/api/leitos")
async def lista_leitos() -> List[Dict[str, Any]]:
    try:
        logger.info(f"Buscando leitos de {API_URL}")

        resposta = requests.get(API_URL, timeout=API_TIMEOUT)
        resposta.raise_for_status()
        dados = resposta.json()

        if not isinstance(dados, list):
            logger.warning(f"API retornou tipo inválido: {type(dados)}")
            raise HTTPException(status_code=502, detail="Resposta inválida do sistema de leitos")

        status_map = {
            "APTO": "APTO",
            "AVAILABLE": "APTO",
            "LIVRE": "APTO",

            "OCUPADO": "OCUPADO",
            "OCCUPIED": "OCUPADO",

            "RESERVADO": "RESERVADO",
            "RESERVED": "RESERVADO",

            "ALTA": "ALTA",
            "TRANSFERENCIA": "BLOQUEADO",
            "DESOCUPADO": "DESOCUPADO",
            "TRANSFERÊNCIA": "BLOQUEADO",
            "BLOQUEADO": "BLOQUEADO",
        }

        # A origem pode trazer mais de um registro do mesmo leito (por exemplo,
        # durante a atualização de um evento). Mantemos somente a ocorrência
        # mais recente de cada leito para o painel nunca montar chamadas
        # duplicadas.
        leitos_por_chave: Dict[str, Dict[str, Any]] = {}

        for item in dados:
            try:
                raw_status = status_do_item(item)
                status = status_map.get(raw_status, "BLOQUEADO")

                bed_number = primeiro_valor(
                    item,
                    ["bed_number", "bed", "leito"],
                    "SEM LEITO",
                )

                if "." in bed_number:
                    quarto_pelo_leito = bed_number.split(".")[0]
                    leito = bed_number
                else:
                    quarto_pelo_leito = bed_number
                    leito = bed_number

                # ward: valor original vindo da origem, ex: "701", "UCC-01",
                # "B-201". É repassado sem alteração para o painel, que faz
                # a identificação da unidade a partir dele.
                ward = primeiro_valor(
                    item,
                    ["ward", "room", "quarto", "enfermaria"],
                )

                unidade = primeiro_valor(
                    item,
                    [
                        "unidade",
                        "unit",
                        "unit_name",
                        "ward_name",
                        "sector",
                        "setor",
                        "ala",
                        "wing",
                        "nursing_unit",
                    ],
                )

                if eh_numero_quarto(ward):
                    quarto = ward
                else:
                    quarto = quarto_pelo_leito

                    if not unidade and ward:
                        unidade = ward

                bed_id = primeiro_valor(item, ["bed_id", "id", "bedId"])
                chave = (
                    f"id:{bed_id}"
                    if bed_id
                    else f"local:{(ward or quarto).strip().upper()}|{leito.strip().upper()}"
                )

                leitos_por_chave[chave] = {
                    "bed_id": bed_id or None,
                    "leito": leito or "SEM LEITO",
                    "quarto": quarto or "SEM QUARTO",
                    "enfermaria": quarto or "SEM QUARTO",
                    "ward": ward or "",
                    "unidade": unidade or "SEM UNIDADE",
                    "status": status,
                    # Horário em que o status foi efetivamente registrado na
                    # origem. Não usar datetime.now() aqui: /api/leitos é
                    # consultado continuamente e isso faria o horário mudar a
                    # cada atualização do painel.
                    "timestamp": primeiro_valor(
                        item,
                        [
                            "last_event_timestamp",
                            "event_timestamp",
                            "status_updated_at",
                            "updated_at",
                            "timestamp",
                        ],
                    ) or None,
                }

            except Exception as item_error:
                logger.error(f"Erro processando item: {item_error}", exc_info=True)

        leitos = list(leitos_por_chave.values())
        logger.info(f"Total de leitos únicos processados: {len(leitos)}")
        return leitos

    except requests.exceptions.Timeout:
        logger.error("Timeout ao conectar à API")
        raise HTTPException(status_code=504, detail="Timeout no sistema de leitos")

    except requests.exceptions.ConnectionError as e:
        logger.error(f"Não foi possível conectar à API: {e}")
        raise HTTPException(status_code=503, detail="Sistema de leitos indisponível")

    except HTTPException:
        raise
    except Exception as e:
        logger.exception(f"Erro inesperado: {e}")
        raise HTTPException(status_code=502, detail="Erro ao consultar o sistema de leitos")


@app.get("/api/health")
async def health_check():
    return {
        "status": "online",
        "timestamp": datetime.now().isoformat(),
    }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app.main:app",
        host="0.0.0.0", 
        port=8001,
        reload=True,
        log_level="info",
    )
