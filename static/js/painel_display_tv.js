let filaEventos = [];
let leitosVisiveisAtuais = [];
let leitoAtualExibindo = null;
let historicoLeitosExibidos = [];
let ultimoTempoAtualizacao = null;
let buscaEmAndamento = false;
let statusConhecidos = new Map();
let estadoInicialCarregado = false;

const CHAVE_STATUS_CONHECIDOS = 'painel-leitos:status-conhecidos:v2';
const CHAVE_HISTORICO = 'painel-leitos:historico:v1';
const STATUS_VISIVEIS = new Set(['APTO', 'DESOCUPADO', 'ALTA']);

const synth = window.speechSynthesis;
let audioAtivo = true;

const mainPanel = document.getElementById('mainPanel');
const displayUnidade = document.getElementById('displayUnidade');
const displayLeito = document.getElementById('displayLeito');
const displayStatus = document.getElementById('displayStatus');
const updateTime = document.getElementById('updateTime');
const filaDisponiveis = document.getElementById('filaDisponiveis');
const filaAltaDesocupados = document.getElementById('filaAltaDesocupados');
const horaAtual = document.getElementById('horaAtual');

// ===== FUNÇÕES AUXILIARES =====

// Mapear número da enfermaria para letra da unidade
function obterUnidadeDoWard(ward) {
    if (!ward) return 'SEM UNIDADE';

    const w = String(ward).toUpperCase().trim();

    //Unidades indentificada por prefixo textual explícito
    if (w.startsWith('UCC-')) return 'UCC';
    if (w.startsWith('RISCO-')) return 'RISCO';
    if (w.startsWith('EST-')) return 'ESTABILIZAÇÃO';
    if (w.startsWith('D-')) return 'D';
    if (w.startsWith('B-')) return 'B';
    if (w === 'ISO') return 'UTI-SEMI-INTENSIVA';

    //UNIDADES INDENTIFICADAS POR NÚMERO DE ENFERMARIA

    const numero = parseInt(w, 10);
    if (!Number.isNaN(numero)) {
        if (numero >= 101 && numero <= 106) return 'UTI-SEMI-INTENSIVA';
        if (numero >= 201 && numero <= 212) return 'TESTE';
        if (numero >= 300 && numero <= 311) return 'C';
        if([403,404,405,406,408,409,410,411,412].includes(numero)) return 'A';
        if(numero >= 602 && numero <= 614) return 'G';
        if(numero >= 701 && numero <= 710) return 'H';
        if(numero >= 801 && numero <= 809) return 'I';
        if(numero >= 901 && numero <= 909) return 'J';
        
    }

    return 'SEM UNIDADE';
}

function chaveLeito(leito) {
    if (leito.bed_id !== undefined && leito.bed_id !== null && String(leito.bed_id).trim()) {
        return `id:${String(leito.bed_id).trim()}`;
    }

    const local = leito.ward || leito.quarto || leito.enfermaria || '';
    return `local:${String(local).trim().toUpperCase()}|${String(leito.leito || '').trim().toUpperCase()}`;
}

function salvarEstadoLocal() {
    try {
        localStorage.setItem(
            CHAVE_STATUS_CONHECIDOS,
            JSON.stringify([...statusConhecidos])
        );
        localStorage.setItem(
            CHAVE_HISTORICO,
            JSON.stringify(historicoLeitosExibidos.slice(0, 20))
        );
    } catch (erro) {
        console.warn('Não foi possível salvar o estado do painel:', erro);
    }
}

function carregarEstadoLocal() {
    try {
        const conhecidosSalvos = localStorage.getItem(CHAVE_STATUS_CONHECIDOS);
        const historicoSalvo = localStorage.getItem(CHAVE_HISTORICO);

        if (conhecidosSalvos !== null) {
            const conhecidos = JSON.parse(conhecidosSalvos);
            if (Array.isArray(conhecidos)) {
                statusConhecidos = new Map(conhecidos);
            }
        }

        if (historicoSalvo !== null) {
            const historico = JSON.parse(historicoSalvo);
            if (Array.isArray(historico)) {
                historicoLeitosExibidos = historico.slice(0, 20).map((leito) => ({
                    ...leito,
                    horaChamada: leito.horaChamada ? new Date(leito.horaChamada) : new Date()
                }));
            }
        }
    } catch (erro) {
        console.warn('Estado local inválido; iniciando painel limpo:', erro);
        statusConhecidos = new Map();
        historicoLeitosExibidos = [];
        estadoInicialCarregado = false;
    }
}

function obterHora(data) {
    if (!data) return '--:--';
    const horario = new Date(data);
    if (Number.isNaN(horario.getTime())) return '--:--';
    return horario.toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit'
    });
}

function anunciarMensagem(texto) {
    if (!audioAtivo || !synth) return;
    
    try {
        synth.cancel();

        const utterance = new SpeechSynthesisUtterance(texto);
        utterance.lang = 'pt-BR';
        utterance.rate = 0.9;
        utterance.pitch = 1.5;
        utterance.volume = 1.0;

        // Tentar usar voz feminina se disponível
        const vozes = synth.getVoices();
        if (vozes && vozes.length > 0) {
            const vozFeminina = vozes.find(v => 
                v.name.toLowerCase().includes('female') || 
                v.name.toLowerCase().includes('feminina') || 
                v.name.toLowerCase().includes('woman')
            );
            if (vozFeminina) {
                utterance.voice = vozFeminina;
            }
        }

        synth.speak(utterance);
    } catch (erro) {
        console.error('Erro ao anunciar:', erro);
    }
}

function anunciarLeito(leito) {
    const mensagens = {
        APTO: `Leito disponível. Unidade ${leito.unidade}. Leito ${leito.leito}.`,
        DESOCUPADO: `Leito desocupado. Unidade ${leito.unidade}. Leito ${leito.leito}.`,
        ALTA: `Leito em alta. Unidade ${leito.unidade}. Leito ${leito.leito}.`
    };

    if (mensagens[leito.status]) {
        anunciarMensagem(mensagens[leito.status]);
    }
}

// ===== BUSCAR E PROCESSAR =====
async function buscarLeitos() {
    // Evita respostas fora de ordem quando a API demora mais que o intervalo.
    if (buscaEmAndamento) return;
    buscaEmAndamento = true;

    try {
        const response = await fetch('/api/leitos', { cache: 'no-store' });
        if (!response.ok) {
            throw new Error(`API indisponível (HTTP ${response.status})`);
        }
        const dados = await response.json();

        if (!Array.isArray(dados)) {
            console.error('API retornou dados inválidos');
            return;
        }

        processarLeitos(dados);
        ultimoTempoAtualizacao = new Date();
        atualizarHora();

    } catch (erro) {
        console.error('Erro ao buscar leitos:', erro);
        updateTime.textContent = 'Sem conexão';
    } finally {
        buscaEmAndamento = false;
    }
}

function processarLeitos(leitos) {
    // A lateral acompanha todos os estados úteis. OCUPADO e estados internos
    // não são exibidos nem anunciados.
    const leitosNormalizados = leitos
        .filter((leito) => STATUS_VISIVEIS.has(String(leito.status).toUpperCase()))
        .map((leito) => {
            const unidade = obterUnidadeDoWard(leito.ward || leito.enfermaria || leito.quarto);

            return {
                ...leito,
                status: String(leito.status).toUpperCase(),
                unidade: unidade,
                quarto: leito.quarto || leito.enfermaria || leito.ward || '',
                leito: leito.leito || leito.bed_number || 'SEM LEITO'
            };
        });

    // Consolida duplicatas que eventualmente venham da API antes de alimentar
    // fila, painel principal ou histórico.
    const leitosVisiveis = [...new Map(
        leitosNormalizados.map((leito) => [chaveLeito(leito), leito])
    ).values()]
        .sort((a, b) => {
            const porUnidade = String(a.unidade).localeCompare(String(b.unidade), 'pt-BR', { numeric: true });
            if (porUnidade !== 0) return porUnidade;
            return String(a.leito).localeCompare(String(b.leito), 'pt-BR', { numeric: true });
        });

    const statusAtuais = new Map(
        leitos.map((leito) => [chaveLeito(leito), String(leito.status || '').toUpperCase()])
    );

    // A lista lateral representa o estado atual recebido da API.
    const horariosAnteriores = new Map(
        leitosVisiveisAtuais.map((leito) => [
            chaveLeito(leito),
            {
                status: leito.status,
                hora: leito.horaMudanca || leito.horaChegada || leito.horaChamada
            }
        ])
    );
    leitosVisiveisAtuais = leitosVisiveis.map((leito) => {
        const anterior = horariosAnteriores.get(chaveLeito(leito));
        const horaEvento = leito.timestamp || null;
        return {
            ...leito,
            // A API fornece o horário real do último evento. O valor anterior
            // só é usado para registros legados que ainda não tenham timestamp.
            horaMudanca: horaEvento || (
                anterior && anterior.status === leito.status
                    ? anterior.hora
                    : new Date()
            )
        };
    });

    // O primeiro carregamento é apenas a linha de base e não repete chamadas.
    if (!estadoInicialCarregado) {
        statusConhecidos = statusAtuais;
        estadoInicialCarregado = true;
        salvarEstadoLocal();
        atualizarFila();
        return;
    }

    // Se o evento que está no painel passou para OCUPADO (ou outro estado
    // interno), ele sai da tela sem gerar uma nova chamada.
    if (
        leitoAtualExibindo &&
        !STATUS_VISIVEIS.has(statusAtuais.get(chaveLeito(leitoAtualExibindo)))
    ) {
        exibirVazio();
    }

    // Toda mudança para APTO, DESOCUPADO ou ALTA gera uma atualização visual.
    // OCUPADO apenas retira o leito da lateral e nunca entra na fila.
    leitosVisiveis.forEach((leito) => {
        const chave = chaveLeito(leito);
        const mudouDeStatus = statusConhecidos.get(chave) !== leito.status;
        const eventoJaEnfileirado = filaEventos.some(
            (item) => chaveLeito(item) === chave && item.status === leito.status
        );

        if (mudouDeStatus && !eventoJaEnfileirado) {
            filaEventos.push({
                ...leito,
                horaMudanca: leito.timestamp || new Date()
            });
        }
    });

    statusConhecidos = statusAtuais;
    salvarEstadoLocal();

    if (!leitoAtualExibindo && filaEventos.length > 0) {
        exibirProximoLeito();
    }

    atualizarFila();
}

// ===== EXIBIÇÃO - SEM DELAY =====
function exibirProximoLeito() {
    if (filaEventos.length === 0) {
        exibirVazio();
        atualizarFila();
        return;
    }

    // Se há um leito sendo exibido, mover para histórico ANTES de exibir o próximo
    if (leitoAtualExibindo) {
        const chaveAtual = chaveLeito(leitoAtualExibindo);
        const jaExisteNoHistorico = historicoLeitosExibidos.some(l => chaveLeito(l) === chaveAtual);
        
        if (!jaExisteNoHistorico) {
            historicoLeitosExibidos.unshift({
                ...leitoAtualExibindo,
                horaChamada: new Date()
            });

            // Manter apenas 20 no histórico
            if (historicoLeitosExibidos.length > 20) {
                historicoLeitosExibidos = historicoLeitosExibidos.slice(0, 20);
            }
            salvarEstadoLocal();
        }
    }

    // Pegar primeiro da fila
    leitoAtualExibindo = filaEventos.shift();

    // Animação SEM DELAY
    mainPanel.classList.remove('novo');
    void mainPanel.offsetWidth;
    mainPanel.classList.add('novo');

    // Exibir IMEDIATAMENTE
    displayUnidade.textContent = `UNIDADE ${String(leitoAtualExibindo.unidade).toUpperCase()}`;
    displayLeito.textContent = `LEITO ${String(leitoAtualExibindo.leito).toUpperCase()}`;
    displayStatus.textContent = textoStatus(leitoAtualExibindo.status);
    mainPanel.dataset.status = leitoAtualExibindo.status.toLowerCase();

    anunciarLeito(leitoAtualExibindo);

    atualizarFila();
}

function exibirVazio() {
    // Mover leito atual para histórico se houver
    if (leitoAtualExibindo) {
        const chaveAtual = chaveLeito(leitoAtualExibindo);
        const jaExisteNoHistorico = historicoLeitosExibidos.some(l => chaveLeito(l) === chaveAtual);
        
        if (!jaExisteNoHistorico) {
            historicoLeitosExibidos.unshift({
                ...leitoAtualExibindo,
                horaChamada: new Date()
            });

            if (historicoLeitosExibidos.length > 20) {
                historicoLeitosExibidos = historicoLeitosExibidos.slice(0, 20);
            }
            salvarEstadoLocal();
        }
    }

    leitoAtualExibindo = null;
    displayUnidade.textContent = '--';
    displayLeito.textContent = '--';
    displayStatus.textContent = 'Aguardando...';
    delete mainPanel.dataset.status;
}

function textoStatus(status) {
    const textos = {
        APTO: 'DISPONÍVEL',
        DESOCUPADO: 'DESOCUPADO',
        ALTA: 'EM ALTA'
    };
    return textos[status] || status;
}

// ===== ATUALIZAR FILA =====
function atualizarFila() {
    const disponiveis = leitosVisiveisAtuais.filter((leito) => leito.status === 'APTO');
    const altaDesocupados = leitosVisiveisAtuais.filter(
        (leito) => leito.status === 'ALTA' || leito.status === 'DESOCUPADO'
    );

    preencherFila(filaDisponiveis, disponiveis, 'Nenhum leito disponível');
    preencherFila(filaAltaDesocupados, altaDesocupados, 'Nenhum leito em alta ou desocupado');
}

function preencherFila(container, leitos, mensagemVazia) {
    container.innerHTML = '';

    if (leitos.length === 0) {
        container.innerHTML = `<div class="fila-empty">${mensagemVazia}</div>`;
        pararScrollAutomatico(container);
        return;
    }

    leitos.forEach((leito) => {
        const item = document.createElement('div');
        item.className = `fila-item status-${leito.status.toLowerCase()}`;

        const horario = leito.horaMudanca || new Date();

        item.innerHTML = `
            <div class="fila-item-unidade">Unidade ${leito.unidade}</div>
            <div class="fila-item-leito">Leito ${leito.leito}</div>
            <div class="fila-item-status">${textoStatus(leito.status)}</div>
            <div class="fila-item-hora">${obterHora(horario)}</div>
        `;

        container.appendChild(item);
    });

    iniciarScrollAutomatico(container);
}

// ===== SCROLL AUTOMÁTICO - MELHORADO =====
const scrollsAutomaticos = new Map();

function pararScrollAutomatico(container) {
    const scroll = scrollsAutomaticos.get(container);
    if (scroll) clearInterval(scroll.intervalo);
    scrollsAutomaticos.delete(container);
    container.scrollTop = 0;
}

function iniciarScrollAutomatico(container) {
    if (container.scrollHeight <= container.clientHeight) {
        pararScrollAutomatico(container);
        return;
    }

    // A lista é redesenhada a cada consulta. Preserve o scroll já ativo para
    // ele não voltar ao topo a cada 1,5 segundo.
    if (scrollsAutomaticos.has(container)) {
        return;
    }

    let scrollPos = 0;
    let direcao = 1;
    const velocidade = 4;

    const intervalo = setInterval(() => {
        try {
            const maxScroll = container.scrollHeight - container.clientHeight;
            
            // Se chegou no fim, volta ao topo
            if (scrollPos >= maxScroll) {
                direcao = -1;
            } 
            // Se chegou no topo, volta a descer
            else if (scrollPos <= 0) {
                direcao = 1;
            }

            scrollPos += velocidade * direcao;
            container.scrollTop = scrollPos;
        } catch (erro) {
            console.error('Erro no scroll:', erro);
        }
    }, 100);

    scrollsAutomaticos.set(container, { intervalo });
}

// ===== ROTAÇÃO =====
function iniciarRotacao() {
    setInterval(() => {
        exibirProximoLeito();
    }, 30000); // A cada 30 segundos
}

// ===== HORA =====
function atualizarHora() {
    const agora = new Date();

    horaAtual.textContent = agora.toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });

    if (!ultimoTempoAtualizacao) return;

    const diff = Math.floor((agora - ultimoTempoAtualizacao) / 1000);

    if (diff < 10) {
        updateTime.textContent = 'Agora';
    } else if (diff < 60) {
        updateTime.textContent = `${diff}s atrás`;
    } else {
        updateTime.textContent = `${Math.floor(diff / 60)}m atrás`;
    }
}

// ===== INICIALIZAR =====
function iniciar() {
    console.log('🚀 Iniciando painel...');
    carregarEstadoLocal();
    atualizarFila();
    buscarLeitos();
    iniciarRotacao();

    setInterval(buscarLeitos, 1500); // Buscar a cada 1.5 segundos (sem delay)
    setInterval(atualizarHora, 1000);
    
    console.log('✅ Painel iniciado!');
}

// Em um F5, preserva também a chamada que estava no painel principal.
window.addEventListener('beforeunload', () => {
    if (!leitoAtualExibindo) return;

    const chaveAtual = chaveLeito(leitoAtualExibindo);
    historicoLeitosExibidos = historicoLeitosExibidos.filter(
        (leito) => chaveLeito(leito) !== chaveAtual
    );
    historicoLeitosExibidos.unshift({
        ...leitoAtualExibindo,
        horaChamada: new Date()
    });
    historicoLeitosExibidos = historicoLeitosExibidos.slice(0, 20);
    salvarEstadoLocal();
});

window.addEventListener('load', iniciar);
