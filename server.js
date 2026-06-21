// WhatsApp Web Bot - Railway + Baileys
const { 
  default: makeWASocket, 
  DisconnectReason, 
  useMultiFileAuthState,
  fetchLatestBaileysVersion 
} = require('@whiskeysockets/baileys');
const express = require('express');
const cors = require('cors');
const axios = require('axios');
const qrcode = require('qrcode-terminal');
const fs = require('fs');
const path = require('path');

require('dotenv').config();

const PORT = process.env.PORT || 8080;
const WEBHOOK_URL = process.env.WEBHOOK_URL || 'https://dge2ha2gcib0xbbfgrd3.helloreaddy.com/functions/v1/whatsapp-webhook';
const API_KEY = process.env.API_KEY || 'readdy-bot-2026-xk9m';

let sock = null;
let qrCode = null;
let connectionState = 'disconnected';
let pairingCode = null;
let phoneNumber = null;

const app = express();
app.use(cors());
app.use(express.json());

function authMiddleware(req, res, next) {
  const key = req.headers['apikey'] || req.headers['x-api-key'] || req.query.apikey;
  if (key !== API_KEY) return res.status(401).json({ error: 'API Key invalida' });
  next();
}

app.get('/', (req, res) => {
  res.json({ status: 'ok', connection: connectionState, webhook: WEBHOOK_URL, timestamp: new Date().toISOString() });
});

app.get('/status', authMiddleware, (req, res) => {
  res.json({ success: true, connection: connectionState, pairingCode, qrReady: !!qrCode, phoneNumber });
});

app.post('/connect', authMiddleware, async (req, res) => {
  const { phone } = req.body;
  if (!phone) return res.status(400).json({ error: 'Numero de telefone obrigatorio (com DDI, ex: 5511999999999)' });
  phoneNumber = phone.replace(/\D/g, '');
  if (connectionState === 'connected') return res.json({ success: true, message: 'Ja conectado', status: 'connected' });
  try {
    await startWhatsApp(phoneNumber);
    res.json({ success: true, status: connectionState, pairingCode, message: 'Conexao iniciada' });
  } catch (err) {
    res.status(500).json({ error: 'Erro ao iniciar conexao: ' + err.message });
  }
});

app.post('/disconnect', authMiddleware, async (req, res) => {
  try {
    if (sock) { await sock.logout(); sock = null; }
    connectionState = 'disconnected'; qrCode = null; pairingCode = null;
    const authDir = path.join(__dirname, 'auth_info_baileys');
    if (fs.existsSync(authDir)) fs.rmSync(authDir, { recursive: true, force: true });
    res.json({ success: true, message: 'Desconectado' });
  } catch (err) { res.status(500).json({ error: 'Erro ao desconectar: ' + err.message }); }
});

app.post('/send', authMiddleware, async (req, res) => {
  const { to, message } = req.body;
  if (!sock || connectionState !== 'connected') return res.status(400).json({ error: 'WhatsApp nao conectado' });
  try {
    const jid = to.replace(/\D/g, '') + '@s.whatsapp.net';
    await sock.sendMessage(jid, { text: message });
    res.json({ success: true, message: 'Mensagem enviada' });
  } catch (err) { res.status(500).json({ error: 'Erro ao enviar: ' + err.message }); }
});

async function startWhatsApp(phone) {
  const authDir = path.join(__dirname, 'auth_info_baileys');
  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  const { version } = await fetchLatestBaileysVersion();
  connectionState = 'connecting'; qrCode = null; pairingCode = null;
  sock = makeWASocket({
    version, auth: state, printQRInTerminal: false,
    logger: undefined, browser: ['Railway Bot', 'Chrome', '1.0'],
    generateHighQualityLinkPreview: true, shouldSyncHistoryMessage: () => false, shouldIgnoreJid: () => false,
  });
  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) {
      qrCode = qr; connectionState = 'qr_ready';
      console.log('QR Code gerado.');
      qrcode.generate(qr, { small: true });
      if (phone) { try { const code = await sock.requestPairingCode(phone); pairingCode = code; console.log('Pairing Code:', code); } catch (err) { console.log('Pairing code nao disponivel:', err.message); } }
    }
    if (connection === 'close') {
      const shouldReconnect = (lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut);
      console.log('Conexao fechada. Reconectar?', shouldReconnect);
      connectionState = 'disconnected'; qrCode = null; pairingCode = null;
      if (shouldReconnect) { console.log('Tentando reconectar em 5s...'); setTimeout(() => startWhatsApp(phoneNumber), 5000); }
    }
    if (connection === 'open') { console.log('WhatsApp conectado!'); connectionState = 'connected'; qrCode = null; pairingCode = null; }
  });
  sock.ev.on('messages.upsert', async (m) => {
    const messages = m.messages;
    for (const msg of messages) {
      if (msg.key.fromMe) continue; if (msg.messageStubType) continue;
      const remoteJid = msg.key.remoteJid;
      const messageId = msg.key.id;
      const phoneMatch = remoteJid?.match(/^(\d+)@s\.whatsapp\.net$/);
      const senderPhone = phoneMatch ? phoneMatch[1] : remoteJid;
      let messageText = '';
      if (msg.message?.conversation) messageText = msg.message.conversation;
      else if (msg.message?.extendedTextMessage?.text) messageText = msg.message.extendedTextMessage.text;
      else if (msg.message?.imageMessage) messageText = '[imagem]';
      else if (msg.message?.videoMessage) messageText = '[video]';
      else if (msg.message?.audioMessage) messageText = '[audio]';
      else if (msg.message?.documentMessage) messageText = '[documento]';
      else if (msg.message?.locationMessage) messageText = '[localizacao]';
      else if (msg.message?.contactMessage) messageText = '[contato]';
      else if (msg.message?.stickerMessage) messageText = '[sticker]';
      if (!messageText) continue;
      console.log('[Mensagem de ' + senderPhone + ']: ' + messageText);
      try {
        const webhookPayload = {
          event: 'messages.upsert',
          data: {
            key: { remoteJid: remoteJid, fromMe: msg.key.fromMe, id: messageId },
            message: { conversation: messageText },
            messageTimestamp: Math.floor(Date.now() / 1000),
            source: 'railway-baileys'
          }
        };
        const response = await axios.post(WEBHOOK_URL, webhookPayload, {
          headers: { 'Content-Type': 'application/json', 'X-Source': 'railway-baileys' },
          timeout: 30000
        });
        if (response.data?.reply) {
          await sock.sendMessage(remoteJid, { text: response.data.reply });
          console.log('[Resposta enviada]: ' + response.data.reply);
        }
      } catch (err) { console.error('Erro ao enviar para webhook:', err.message); }
    }
  });
  sock.ev.on('creds.update', saveCreds);
}

app.listen(PORT, () => {
  console.log('WhatsApp Web Bot - Railway rodando na porta ' + PORT);
  console.log('Webhook: ' + WEBHOOK_URL);
  console.log('Para conectar: POST /connect');
});