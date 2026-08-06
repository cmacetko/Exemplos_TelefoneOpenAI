/**
 * Ponte entre uma ligacao telefonica (Twilio) e a Realtime API da OpenAI.
 *
 * O caminho do audio, nos dois sentidos:
 *
 *   telefone  <->  Twilio  <->  (WebSocket "Media Stream")  <->  este servidor
 *                                                                     <->
 *                                              (WebSocket) <->  OpenAI Realtime
 *
 * Este arquivo nao converte audio: Twilio fala G.711 u-law em base64, e a
 * Realtime API aceita exatamente esse formato. A ponte so repassa os pacotes.
 */

import Fastify from 'fastify';
import WebSocket from 'ws';
import dotenv from 'dotenv';
import twilio from 'twilio';
import fastifyFormBody from '@fastify/formbody';
import fastifyWs from '@fastify/websocket';
import { fileURLToPath } from 'url';
import path from 'path';
import fastifyStatic from '@fastify/static';

dotenv.config();

const CHAVE_OPENAI = process.env.OPENAI_API_KEY;
const PORTA = process.env.PORT || 3009;
const DOMINIO = process.env.DOMINIO;

// A voz que a OpenAI usa para falar. Outras: alloy, echo, shimmer, verse.
const VOZ = 'sage';

// O prompt: e ele que define QUEM atende do outro lado da linha.
const PROMPT = [
    'Voce e um assistente de voz por telefone, falando em portugues do Brasil.',
    'Voce E um assistente virtual e admite isso na hora se perguntarem.',
    '',
    'Como falar ao telefone:',
    '- Frases curtas. Ninguem acompanha paragrafo por audio.',
    '- Numeros por extenso: "trinta reais", nao "R$ 30,00".',
    '- Sem markdown, sem asteriscos, sem emoji: tudo vira som.',
    '- Se nao entender, peca para repetir em vez de adivinhar.',
    '',
    'Sua tarefa: confirmar um horario de atendimento com a pessoa.',
    'Pergunte se o horario marcado ainda serve e agradeca no fim.'
].join('\n');

const raiz = path.dirname(fileURLToPath(import.meta.url));

const app = Fastify();
app.register(fastifyFormBody);
app.register(fastifyWs);
app.register(fastifyStatic, { root: path.join(raiz, 'publico') });

// O prompt escolhido na pagina para a proxima ligacao. Um exemplo didatico
// atende uma ligacao por vez; um sistema de verdade guardaria isto por
// CallSid, porque o Twilio manda o SID no evento "start" do stream.
let promptDaVez = PROMPT;

/**
 * Origina a ligacao a partir da pagina.
 */
app.post('/ligar', async (requisicao, resposta) => {
    const { numero, prompt } = requisicao.body || {};

    if (!/^\+[1-9]\d{7,14}$/.test(numero || '')) {
        return resposta.code(400).send({
            erro: 'Numero fora do padrao E.164. Ex.: +5511999999999'
        });
    }

    if (!DOMINIO) {
        return resposta.code(500).send({
            erro: 'Falta DOMINIO no .env — sem ele o Twilio nao sabe onde buscar o TwiML.'
        });
    }

    promptDaVez = prompt || PROMPT;

    try {
        const cliente = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
        const chamada = await cliente.calls.create({
            to: numero,
            from: process.env.TWILIO_PHONE_NUMBER,
            url: `https://${DOMINIO}/chamada`
        });

        resposta.send({ numero, sid: chamada.sid });
    } catch (erro) {
        resposta.code(500).send({ erro: erro.message });
    }
});

/**
 * O TwiML: a resposta que diz ao Twilio o que fazer com a ligacao atendida.
 *
 * <Connect><Stream> e o pulo do gato — ele abre um WebSocket de volta para
 * este servidor com o audio ao vivo. Sem <Connect>, o Twilio executaria os
 * verbos e desligaria.
 */
app.all('/chamada', async (requisicao, resposta) => {
    const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <Stream url="wss://${requisicao.headers.host}/audio" />
  </Connect>
</Response>`;

    resposta.type('text/xml').send(twiml);
});

app.register(async (app) => {
    app.get('/audio', { websocket: true }, (telefone) => {
        console.log('[twilio] ligacao conectada');

        let streamSid = null;
        let marcadores = [];
        let ultimaFala = null;
        let tempoAtual = 0;
        let inicioDaResposta = null;

        const openai = new WebSocket(
            'wss://api.openai.com/v1/realtime?model=gpt-4o-realtime-preview',
            {
                headers: {
                    Authorization: `Bearer ${CHAVE_OPENAI}`,
                    'OpenAI-Beta': 'realtime=v1'
                }
            }
        );

        // Configura a sessao. O formato g711_ulaw nos dois lados e o que
        // dispensa qualquer transcodificacao de audio nesta ponte.
        const iniciarSessao = () => {
            openai.send(JSON.stringify({
                type: 'session.update',
                session: {
                    turn_detection: { type: 'server_vad' },
                    input_audio_format: 'g711_ulaw',
                    output_audio_format: 'g711_ulaw',
                    voice: VOZ,
                    instructions: promptDaVez,
                    modalities: ['text', 'audio'],
                    temperature: 0.8
                }
            }));

            // Sem isto, os dois lados ficam esperando o outro falar primeiro.
            openai.send(JSON.stringify({
                type: 'conversation.item.create',
                item: {
                    type: 'message',
                    role: 'user',
                    content: [{
                        type: 'input_text',
                        text: 'Cumprimente a pessoa e diga a que veio, em portugues.'
                    }]
                }
            }));
            openai.send(JSON.stringify({ type: 'response.create' }));
        };

        /**
         * A pessoa voltou a falar por cima da IA (barge-in).
         *
         * Dois descartes sao necessarios, e esquecer um deles e o bug classico:
         * o "truncate" corta o que a IA acha que ja falou (senao ela responde
         * como se tivesse dito o texto inteiro), e o "clear" joga fora o audio
         * que ja esta na fila do Twilio (senao a voz continua saindo por
         * segundos depois de a pessoa interromper).
         */
        const aoInterromper = () => {
            if (marcadores.length === 0 || inicioDaResposta === null) return;

            if (ultimaFala) {
                openai.send(JSON.stringify({
                    type: 'conversation.item.truncate',
                    item_id: ultimaFala,
                    content_index: 0,
                    audio_end_ms: tempoAtual - inicioDaResposta
                }));
            }

            telefone.send(JSON.stringify({ event: 'clear', streamSid }));

            marcadores = [];
            ultimaFala = null;
            inicioDaResposta = null;
        };

        openai.on('open', () => {
            console.log('[openai] conectado');
            setTimeout(iniciarSessao, 100);
        });

        openai.on('message', (dados) => {
            const evento = JSON.parse(dados.toString());

            if (evento.type === 'response.audio.delta' && evento.delta) {
                // O delta ja vem em base64 u-law: repassa como veio.
                telefone.send(JSON.stringify({
                    event: 'media',
                    streamSid,
                    media: { payload: evento.delta }
                }));

                if (inicioDaResposta === null) inicioDaResposta = tempoAtual;
                if (evento.item_id) ultimaFala = evento.item_id;

                telefone.send(JSON.stringify({
                    event: 'mark',
                    streamSid,
                    mark: { name: 'trecho' }
                }));
                marcadores.push('trecho');
            }

            if (evento.type === 'input_audio_buffer.speech_started') {
                aoInterromper();
            }

            if (evento.type === 'error') {
                console.error('[openai] erro:', evento.error);
            }
        });

        telefone.on('message', (mensagem) => {
            const dados = JSON.parse(mensagem);

            switch (dados.event) {
                case 'start':
                    streamSid = dados.start.streamSid;
                    inicioDaResposta = null;
                    tempoAtual = 0;
                    console.log('[twilio] stream iniciado', streamSid);
                    break;

                case 'media':
                    // O relogio do Twilio: e com ele que se mede quanto da
                    // resposta a pessoa realmente ouviu antes de interromper.
                    tempoAtual = dados.media.timestamp;
                    if (openai.readyState === WebSocket.OPEN) {
                        openai.send(JSON.stringify({
                            type: 'input_audio_buffer.append',
                            audio: dados.media.payload
                        }));
                    }
                    break;

                case 'mark':
                    marcadores.shift();
                    break;
            }
        });

        telefone.on('close', () => {
            if (openai.readyState === WebSocket.OPEN) openai.close();
            console.log('[twilio] ligacao encerrada');
        });

        openai.on('error', (erro) => console.error('[openai] websocket:', erro));
    });
});

app.listen({ port: PORTA, host: '0.0.0.0' }, (erro) => {
    if (erro) {
        console.error(erro);
        process.exit(1);
    }
    console.log(`Servidor ouvindo em http://localhost:${PORTA}`);
});
