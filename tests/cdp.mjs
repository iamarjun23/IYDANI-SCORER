// Shared by the *.smoke.mjs checks: connect to a running app over the Chrome
// DevTools Protocol (`npx electron . --remote-debugging-port=<port>`; the port
// is the script's first argument) and hand back the few helpers they all use.
export async function connect(defaultPort) {
  const port = process.argv[2] || defaultPort;
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json());
  const target = targets.find(t => t.type === 'page' && t.url.includes('/src/renderer/index.html'));
  if (!target) throw new Error('No Electron renderer target found — is the app running?');

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    socket.addEventListener('open', res, { once: true });
    socket.addEventListener('error', rej, { once: true });
  });

  let messageId = 0;
  const command = (method, params = {}) => {
    const id = ++messageId;
    return new Promise((res, rej) => {
      const onMessage = event => {
        const reply = JSON.parse(event.data);
        if (reply.id !== id) return;
        socket.removeEventListener('message', onMessage);
        if (reply.error) rej(new Error(reply.error.message));
        else if (reply.result.exceptionDetails) {
          rej(new Error(reply.result.exceptionDetails.exception?.description
            || reply.result.exceptionDetails.text));
        } else res(reply.result);
      };
      socket.addEventListener('message', onMessage);
      socket.send(JSON.stringify({ id, method, params }));
    });
  };

  const evaluate = async expression => {
    const { result } = await command('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true,
    });
    return result.value;
  };

  const mouse = (type, x, y, extra = {}) => command('Input.dispatchMouseEvent', {
    type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1,
    clickCount: 1, ...extra,
  });

  const wait = ms => new Promise(r => { setTimeout(r, ms); });
  return { socket, command, evaluate, mouse, wait };
}
