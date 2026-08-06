# Exemplos_TelefoneOpenAI

Liga para um telefone de verdade e entrega a conversa para um prompt da
OpenAI. Quem atende do outro lado da linha ouve, responde e pode interromper
— a voz e gerada ao vivo pela Realtime API.

Artigo com a explicacao completa:
<https://blog.palomamacetko.com.br/nodejs-ligacao-telefonica-com-ia-openai-realtime-twilio/>

## Como funciona

```
telefone <-> Twilio <-> WebSocket <-> este servidor <-> WebSocket <-> OpenAI Realtime
```

O servidor nao converte audio. O Twilio entrega G.711 u-law em base64, e a
Realtime API aceita exatamente esse formato — a ponte so repassa os pacotes.

| Arquivo | Papel |
|---|---|
| `servidor.js` | A ponte: TwiML, WebSocket do Twilio e da OpenAI, e a rota `/ligar` |
| `ligar.js` | Origina a ligacao pela linha de comando |
| `publico/index.html` | Pagina com o formulario: numero + prompt |

## Rodando

```bash
npm install
cp .env.exemplo .env    # preencha as chaves
npm start               # sobe na porta 3009
```

O Twilio precisa alcancar o seu servidor pela internet, entao em
desenvolvimento abra um tunel e ponha o host no `DOMINIO` do `.env`:

```bash
ngrok http 3009
```

Depois acesse <http://localhost:3009>, informe o numero e clique em ligar.
Ou pela linha de comando:

```bash
node ligar.js +5511999999999
```

## As armadilhas

**O numero precisa estar em E.164.** Com `+`, codigo do pais, DDD e numero,
tudo junto: `+5511999999999`. Sem o `+`, o erro que o Twilio devolve fala em
"numero invalido" sem dizer que o problema foi o formato.

**`<Connect><Stream>` e o que mantem a ligacao viva.** Com `<Say>` sozinho o
Twilio fala a frase e desliga. E o `<Connect>` que abre o WebSocket de volta
para o servidor com o audio ao vivo.

**Interromper exige dois descartes, nao um.** Quando a pessoa fala por cima
da IA, e preciso mandar `conversation.item.truncate` para a OpenAI (senao ela
segue achando que falou o texto inteiro) **e** `clear` para o Twilio (senao o
audio ja enfileirado continua saindo por segundos). Esquecer o segundo e o
bug mais comum: a pessoa interrompe e a voz nao para.

**O relogio e o do Twilio.** O `timestamp` de cada pacote `media` e o que
mede quanto da resposta a pessoa realmente ouviu antes de interromper. Sem
ele nao da para cortar no ponto certo.

## Reproduzindo a falha de proposito

Para ver o servidor recusar o numero, mande um sem o `+`:

```bash
curl -X POST http://localhost:3009/ligar \
  -H "Content-Type: application/json" \
  -d '{"numero":"11999999999"}'
```

Devolve `400` com a mensagem do formato, sem gastar uma chamada no Twilio.

## Aviso

Ligacao automatizada tem regra. Avise que a chamada e feita por um assistente
virtual, respeite quem pedir para nao ligar mais, e nao use isto para
telemarketing nao solicitado. O prompt de exemplo assume ser um assistente
virtual de proposito — nao mude isso para fingir ser humano.
