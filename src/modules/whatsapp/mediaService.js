const axios = require('axios');
const { getEnv } = require('../../config/env');
const { logger } = require('../../utils/logger');
const { cleanText } = require('../../utils/sanitize');

class MediaService {
  constructor({ whatsappClient, httpClient = axios } = {}) {
    this.whatsappClient = whatsappClient;
    this.http = httpClient;
  }

  /**
   * Transcribes an incoming WhatsApp voice/audio message using OpenAI Whisper or Gemini.
   * Returns { transcript, error } without crashing the main message flow.
   */
  async transcribeAudio(media, { whatsappClient = null } = {}) {
    const env = getEnv();
    const client = whatsappClient || this.whatsappClient;
    if (!media?.id) {
      return { transcript: null, error: 'Missing media ID' };
    }

    if (!client?.isConfigured()) {
      return { transcript: null, error: 'WhatsApp Cloud API media fetch not configured' };
    }

    try {
      let buffer;
      let mimeType = media.mimeType || 'audio/ogg';

      if (media.rawMessage && typeof client?.downloadBaileysMediaBuffer === 'function') {
        buffer = await client.downloadBaileysMediaBuffer(media.rawMessage);
      } else {
        const meta = await client.getMediaMetadata(media.id);
        if (!meta?.url) {
          return { transcript: null, error: 'Media download URL unavailable' };
        }
        buffer = await client.downloadMediaBuffer(meta.url);
        mimeType = media.mimeType || meta.mime_type || 'audio/ogg';
      }

      if (env.openaiApiKey) {
        const text = await this.transcribeWithOpenAI(buffer, mimeType, env);
        return { transcript: cleanText(text, 4000) || null, error: null };
      }

      if (env.geminiApiKey) {
        const text = await this.transcribeWithGemini(buffer, mimeType, env);
        return { transcript: cleanText(text, 4000) || null, error: null };
      }

      return { transcript: null, error: 'No AI transcription key configured' };
    } catch (err) {
      logger.warn({ err: err.message, mediaId: media.id }, 'Audio transcription failed');
      return { transcript: null, error: err.message };
    }
  }

  async transcribeWithOpenAI(buffer, mimeType, env) {
    const ext = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('mpeg') ? 'mp3' : 'ogg';
    const form = new FormData();
    form.append('model', env.openaiTranscriptionModel);
    form.append('file', new Blob([buffer], { type: mimeType }), `voice.${ext}`);

    const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.openaiApiKey}` },
      body: form,
      signal: AbortSignal.timeout(env.aiTimeoutMs)
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`OpenAI transcription HTTP ${response.status}: ${detail.slice(0, 200)}`);
    }

    const data = await response.json();
    return data?.text || '';
  }

  async transcribeWithGemini(buffer, mimeType, env) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${env.geminiModel}:generateContent?key=${encodeURIComponent(env.geminiApiKey)}`;
    const res = await this.http.post(
      url,
      {
        contents: [
          {
            role: 'user',
            parts: [
              { text: 'Transcribe this voice message accurately into plain text only.' },
              {
                inlineData: {
                  mimeType: mimeType.split(';')[0],
                  data: buffer.toString('base64')
                }
              }
            ]
          }
        ]
      },
      { timeout: env.aiTimeoutMs }
    );

    const parts = res.data?.candidates?.[0]?.content?.parts || [];
    return parts.map((p) => p.text || '').join('').trim();
  }
}

module.exports = { MediaService };
