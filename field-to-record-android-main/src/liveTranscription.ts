import { getBaseUrl } from './api';

export type LiveTranscriptEvent = {
  type: 'partial' | 'final';
  utterance_id: number;
  text: string;
};

export type LiveTranscriptionSession = {
  sendPcmBase64: (pcmBase64: string) => void;
  finish: () => Promise<string>;
  cancel: () => void;
};

const decodeBase64 = (value: string): Uint8Array => {
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const bytes: number[] = [];
  let accumulator = 0;
  let bitCount = 0;

  for (const char of value) {
    if (char === '=') {
      break;
    }
    const digit = alphabet.indexOf(char);
    if (digit < 0) {
      throw new Error('Invalid base64 PCM audio chunk');
    }
    accumulator = accumulator * 64 + digit;
    bitCount += 6;
    if (bitCount >= 8) {
      bitCount -= 8;
      const divisor = 2 ** bitCount;
      bytes.push(Math.floor(accumulator / divisor) % 256);
      accumulator %= divisor;
    }
  }
  return new Uint8Array(bytes);
};

export async function connectLiveTranscription(
  onTranscript: (event: LiveTranscriptEvent) => void,
  onError: (message: string) => void,
): Promise<LiveTranscriptionSession> {
  const baseUrl = (await getBaseUrl()).replace(/\/+$/, '');
  const websocketUrl = `${baseUrl
    .replace(/^http:/i, 'ws:')
    .replace(/^https:/i, 'wss:')}/ws/transcribe`;
  const socket = new WebSocket(websocketUrl);

  return new Promise((resolve, reject) => {
    let ready = false;
    let closed = false;
    let readyTimer: ReturnType<typeof setTimeout>;
    let completion:
      | {
          resolve: (text: string) => void;
          reject: (error: Error) => void;
          timer: ReturnType<typeof setTimeout>;
        }
      | undefined;

    const fail = (message: string) => {
      if (closed) {
        return;
      }
      if (!ready) {
        clearTimeout(readyTimer);
      }
      if (!ready) {
        reject(new Error(message));
      } else {
        onError(message);
      }
      closed = true;
      if (completion) {
        clearTimeout(completion.timer);
        completion.reject(new Error(message));
        completion = undefined;
      }
      socket.close();
    };

    const session: LiveTranscriptionSession = {
      sendPcmBase64: pcmBase64 => {
        if (closed || socket.readyState !== WebSocket.OPEN) {
          return;
        }
        try {
          const bytes = decodeBase64(pcmBase64);
          const audioBuffer = new ArrayBuffer(bytes.byteLength);
          new Uint8Array(audioBuffer).set(bytes);
          socket.send(audioBuffer);
        } catch (error) {
          fail(error instanceof Error ? error.message : String(error));
        }
      },
      finish: () =>
        new Promise((resolveCompletion, rejectCompletion) => {
          if (closed || socket.readyState !== WebSocket.OPEN) {
            rejectCompletion(
              new Error('Live transcription connection is not available'),
            );
            return;
          }
          const timer = setTimeout(() => {
            completion = undefined;
            closed = true;
            socket.close();
            rejectCompletion(
              new Error('Timed out waiting for final transcription'),
            );
          }, 60000);
          completion = {
            resolve: resolveCompletion,
            reject: rejectCompletion,
            timer,
          };
          socket.send(JSON.stringify({ type: 'stop' }));
        }),
      cancel: () => {
        if (closed) {
          return;
        }
        closed = true;
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'cancel' }));
        }
        socket.close();
      },
    };

    readyTimer = setTimeout(() => {
      if (!ready) {
        fail('Timed out connecting to live transcription');
      }
    }, 2500);

    socket.onmessage = message => {
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(String(message.data)) as Record<string, unknown>;
      } catch {
        return;
      }

      if (payload.type === 'ready' && !ready) {
        try {
          socket.send(JSON.stringify({ type: 'start' }));
          ready = true;
          clearTimeout(readyTimer);
          resolve(session);
        } catch (error) {
          fail(error instanceof Error ? error.message : String(error));
        }
        return;
      }
      if (
        (payload.type === 'partial' || payload.type === 'final') &&
        typeof payload.text === 'string'
      ) {
        onTranscript({
          type: payload.type,
          utterance_id: Number(payload.utterance_id) || 0,
          text: payload.text,
        });
        return;
      }
      if (payload.type === 'completed' && completion) {
        clearTimeout(completion.timer);
        const pending = completion;
        completion = undefined;
        closed = true;
        pending.resolve(
          typeof payload.transcript === 'string' ? payload.transcript : '',
        );
        socket.close();
        return;
      }
      if (payload.type === 'error') {
        fail(
          typeof payload.message === 'string'
            ? payload.message
            : 'Live transcription failed',
        );
      }
    };

    socket.onerror = () => fail('Could not connect to live transcription');
    socket.onclose = () => {
      if (!ready) {
        clearTimeout(readyTimer);
        reject(
          new Error('Live transcription connection closed before it was ready'),
        );
      } else if (completion) {
        clearTimeout(completion.timer);
        completion.reject(
          new Error('Live transcription connection closed before completion'),
        );
        completion = undefined;
      }
      closed = true;
    };
  });
}
