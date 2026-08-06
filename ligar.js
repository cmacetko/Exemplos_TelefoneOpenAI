/**
 * Origina a ligacao: manda o Twilio discar e apontar a chamada atendida
 * para o /chamada do servidor.
 *
 * Uso:  node ligar.js +5511999999999
 */

import twilio from 'twilio';
import dotenv from 'dotenv';

dotenv.config();

const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER, DOMINIO } = process.env;

const destino = process.argv[2];

if (!destino) {
    console.error('Uso: node ligar.js +5511999999999');
    process.exit(1);
}

// O E.164 nao e frescura do Twilio: sem o "+" e o codigo do pais a API
// recusa o numero, e o erro que volta fala de "numero invalido" sem dizer
// que o que faltou foi o formato.
if (!/^\+[1-9]\d{7,14}$/.test(destino)) {
    console.error(`Numero fora do padrao E.164: ${destino}`);
    console.error('Use +55 + DDD + numero, tudo junto. Ex.: +5511999999999');
    process.exit(1);
}

if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !TWILIO_PHONE_NUMBER || !DOMINIO) {
    console.error('Faltam variaveis no .env (veja o .env.exemplo)');
    process.exit(1);
}

const cliente = twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN);

const chamada = await cliente.calls.create({
    to: destino,
    from: TWILIO_PHONE_NUMBER,
    // Quando a pessoa atender, o Twilio busca o TwiML nesta URL.
    url: `https://${DOMINIO}/chamada`
});

console.log(`Ligando para ${destino}`);
console.log(`SID da chamada: ${chamada.sid}`);
