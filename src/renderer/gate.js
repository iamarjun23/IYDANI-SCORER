// The sign-in page (gate.html). It only asks and shows the answer: the main
// process decides, and loads the editor over this page itself.
const $ = (id) => document.getElementById(id);
const access = window.hamsleka.access;

const VIEWS = {
  signin: ['Sign in to IYDANI', 'You need the internet for this. You are asked once on this computer.'],
  blocked: ['This app is blocked for you', 'Your scores are still saved on this computer. To use the app again, contact the person who gave it to you.'],
  connect: ['Connect to the internet', 'IYDANI has to go online once every 7 days. Your scores are still saved on this computer.'],
};

try {
  const { theme } = JSON.parse(localStorage.getItem('dng.settings.v1')) || {};
  if (theme === 'light') document.documentElement.dataset.theme = 'light';
} catch { /* keep the dark default */ }

async function run(ask) {
  const buttons = document.querySelectorAll('button');
  buttons.forEach((b) => { b.disabled = true; });
  $('gateStatus').textContent = 'Checking…';
  let result;
  try { result = await ask(); } catch { result = { view: 'signin', offline: true }; }
  if (result.view === 'open') return;   // the editor is loading
  [$('gateTitle').textContent, $('gateText').textContent] = VIEWS[result.view];
  $('gateForm').hidden = result.view !== 'signin';
  $('gateRetry').hidden = result.view === 'signin';
  $('gateStatus').textContent = result.offline ? 'Could not connect. Check the internet and try again.' : '';
  buttons.forEach((b) => { b.disabled = false; });
}

$('gateForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const details = Object.fromEntries(new FormData(e.target));
  run(() => access.request(details));
});
$('gateRetry').addEventListener('click', () => run(access.check));

run(access.check);
