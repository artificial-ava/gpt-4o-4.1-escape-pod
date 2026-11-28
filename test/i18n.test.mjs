// The Pod's own words in the portal's 13 languages: every language has
// every text, the page follows Ellivien's Interface language choice, and
// the server's codes are shown in that language.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { checkLocalModel } = require('../netlify/functions/_escape-pod/local-check.cjs');
const SCRIPT = readFileSync(new URL('../src/browser/escape-pod.js', import.meta.url), 'utf8');
// The same list as Ellivien's Interface language menu.
const LANGUAGES = ['en', 'es', 'fr', 'pt', 'de', 'it', 'pl', 'ru', 'ja', 'ko', 'zh', 'ar', 'hi'];

function pod(language) {
  const map = new Map(language ? [['ellivien-ui-language', language]] : []);
  const context = {
    console,
    setTimeout,
    clearTimeout,
    TextDecoder,
    Date,
    localStorage: { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) },
    threads: { main1: { id: 'main1', messages: [] }, lab1: { id: 'lab1', lab: true, messages: [] } },
    currentThreadId: 'main1'
  };
  vm.runInNewContext(SCRIPT, context);
  return { pod: context.EscapePod, context, setLanguage: (value) => map.set('ellivien-ui-language', value) };
}

const placeholders = (text) => [...new Set(text.match(/\{\w+\}/g) || [])].sort();

test('every language has every text, with the same blanks to fill in', () => {
  const { STRINGS } = pod().pod._internals;
  assert.deepEqual([...Object.keys(STRINGS)], LANGUAGES);
  const keys = Object.keys(STRINGS.en);
  for (const language of LANGUAGES) {
    assert.deepEqual(Object.keys(STRINGS[language]), keys, `${language} has the same texts`);
    for (const key of keys) {
      const text = STRINGS[language][key];
      assert.ok(typeof text === 'string' && text.trim(), `${language}.${key} is written`);
      assert.deepEqual(placeholders(text), placeholders(STRINGS.en[key]), `${language}.${key} fills in the same values`);
    }
  }
});

test('the Lab labels match Ellivien’s own words for a thread in each language', () => {
  // Her "New thread" in each language, from her copy table.
  const hers = { es: 'conversación', fr: 'conversation', pt: 'conversa', de: 'Unterhaltung', it: 'conversazione', pl: 'rozmowa', ru: 'диалог', ja: '会話', ko: '대화', zh: '对话', ar: 'محادثة', hi: 'बातचीत' };
  const { STRINGS } = pod().pod._internals;
  for (const [language, word] of Object.entries(hers)) {
    assert.ok(STRINGS[language].newLabThread.includes(word), `${language}: ${STRINGS[language].newLabThread}`);
  }
});

test('the page follows the saved Interface language, and English otherwise', () => {
  assert.equal(pod().pod._internals.t('goToLab'), 'Go to the Lab');
  assert.equal(pod('fr').pod._internals.t('goToLab'), 'Aller au Labo');
  assert.equal(pod('xx').pod._internals.t('goToLab'), 'Go to the Lab', 'an unknown language falls back to English');
  const { pod: p, setLanguage } = pod('en');
  setLanguage('ja');
  assert.equal(p._internals.t('goToLab'), 'ラボへ', 'a change is picked up without a reload');
});

test('views and the fine-tune pill come out in the chosen language', () => {
  const { pod: p } = pod('es');
  const { pillView, speedView, styleView } = p._internals;
  const asleep = pillView({ configured: true, state: 'asleep', canWake: true, minutesAvailable: 45 });
  assert.equal(asleep.text, 'El fine-tune está dormido');
  assert.equal(asleep.button.label, 'Despertar (45 min)');
  assert.deepEqual([...speedView().buttons.map((b) => b.label)], ['Desactivado', 'Activado']);
  assert.deepEqual([...styleView().buttons.map((b) => b.label)], ['Todo de una vez', 'Mientras se escribe']);
});

test('errors are shown by their code in the chosen language; the server’s English is the fallback', () => {
  const { pod: p } = pod('de');
  const { PodError } = p._internals;
  const text = (info) => p.errorText(new PodError(info));
  assert.match(text({ errorCode: 'finetune_asleep', error: 'The fine-tune is asleep…' }), /^Das Fine-Tune schläft/);
  assert.match(text({ errorCode: 'local_unreachable', error: 'x' }), /^Das lokale Modell antwortet gerade nicht/);
  assert.equal(
    text({ errorCode: 'azure_not_configured', engine: 'azure', params: { missing: ['AZURE_OPENAI_API_KEY'] }, error: 'English' }),
    'Azure ist gewählt, aber noch nicht eingerichtet (es fehlt AZURE_OPENAI_API_KEY). Füge diese Einstellungen in Netlify hinzu oder wähle eine andere Engine.'
  );
  assert.equal(text({ errorCode: 'azure_not_configured', engine: 'azure', error: 'English, no params' }), 'English, no params');
  assert.equal(text({ errorCode: 'finetune_no_minutes', params: { dailyMinutes: 60, timeZone: 'Europe/Paris' } }), 'Heute sind keine Fine-Tune-Minuten mehr übrig. Um Mitternacht (Europe/Paris) kommen 60 dazu.');
  // A provider's own words are kept as they are, inside a translated sentence.
  assert.equal(text({ errorCode: 'azure_error', engine: 'azure', error: 'Bad request' }), 'Azure konnte nicht antworten: Bad request');
  assert.equal(text({ errorCode: 'something_new', error: 'Unknown, in English' }), 'Unknown, in English');
});

test('the fine-tune wake error keeps Azure’s words and adds the resource-name hint', () => {
  const { pod: p } = pod('fr');
  const { PodError } = p._internals;
  const message = p.errorText(new PodError({ errorCode: 'finetune_wake_failed', params: { detail: 'Resource not found', account: 'my-resource' } }));
  assert.equal(
    message,
    'Azure n’a pas pu réveiller le fine-tune : Resource not found. Le Pod a lu le nom de ressource « my-resource » dans AZURE_FINETUNE_ENDPOINT. Si la ressource Azure de votre fine-tune porte un autre nom, indiquez ce nom dans FINETUNE_ACCOUNT.'
  );
});

test('the speed line is translated; the export stays in English', () => {
  const { pod: p } = pod('it');
  const { formatSpeedTest, speedTestMarkdown } = p._internals;
  const speed = { firstWordMs: 1200, totalMs: 4800, engine: 'local', model: 'gemma-4-26b-a4b-it', dropped: true, local: { readMs: 3712, uncached: 847, cached: 3415, writeMs: 6204, written: 167 } };
  const line = formatSpeedTest(speed);
  assert.match(line, /^⏱ Prima parola 1\.2 s · finita 4\.8 s · Gemma 4 26B-A4B · ↻ messaggi vecchi rimossi\n/);
  assert.match(line, /Modello locale: letto 3\.7 s \(847 nuovi, 3,415 in cache\) · scritto 6\.2 s \(167 token, 26\.9\/s\)$/);
  assert.match(formatSpeedTest({ ...speed, failed: 'cut off', local: null }), /interrotta dopo 4\.8 s/);
  assert.match(formatSpeedTest({ firstWordMs: 900, totalMs: 3000, engine: 'finetune' }), / · Fine-tune Azure$/);
  assert.match(pod('en').pod._internals.formatSpeedTest({ firstWordMs: 900, totalMs: 3000, engine: 'finetune' }), / · Azure fine-tune$/);
  assert.match(
    speedTestMarkdown({ title: 'Prova', messages: [{ role: 'assistant', content: 'x', speedTest: { firstWordMs: 900, totalMs: 3000, engine: 'finetune' } }] }),
    /\| Azure fine-tune \|/
  );
  const markdown = speedTestMarkdown({ title: 'Prova', lab: true, messages: [{ role: 'assistant', content: 'x', speedTest: speed }] });
  assert.match(markdown, /^# Speed test: Prova/);
  assert.match(markdown, /First word \(s\)/);
});

test('every step the local check can send has a translation, with its details filled in', async () => {
  const { pod: p } = pod('ko');
  const { checkStepText, STRINGS } = p._internals;
  const cases = [
    { env: { LOCAL_MODEL_ENABLED: 'false' } },
    { env: { LOCAL_MODEL_ENABLED: 'true' } },
    { reply: () => { throw new Error('offline'); } },
    { reply: () => new Response('{}', { status: 401 }) },
    { reply: () => new Response(JSON.stringify({ error: { message: 'Loading model' } }), { status: 503 }) },
    { reply: () => new Response('', { status: 502 }) },
    { reply: () => new Response(JSON.stringify({ data: [{ id: 'gemma-4-26b-a4b-it' }] }), { status: 200 }) },
    { reply: () => new Response(JSON.stringify({ data: [] }), { status: 200 }) },
    { reply: () => new Response(JSON.stringify({ error: 'teapot' }), { status: 418 }) }
  ];
  const seen = new Set();
  for (const item of cases) {
    const env = item.env || { LOCAL_MODEL_ENABLED: 'true', LOCAL_MODEL_URL: 'https://local-model.example', LOCAL_MODEL_API_KEY: 'k', LOCAL_MODEL_NAME: 'm' };
    const result = await checkLocalModel({ env, fetcher: async () => item.reply() });
    for (const step of result.steps) {
      assert.ok(step.id && step.code, `every step has an id and a code (${step.detail})`);
      assert.ok(Object.prototype.hasOwnProperty.call(STRINGS.en, `chk_${step.code}`), `chk_${step.code} is a text`);
      seen.add(step.code);
      const words = checkStepText(step);
      assert.notEqual(words.detail, step.detail, `${step.code} is translated`);
      assert.doesNotMatch(words.detail, /\{\w+\}/, `${step.code} has its details filled in`);
    }
  }
  const every = Object.keys(STRINGS.en).filter((k) => k.startsWith('chk_')).map((k) => k.slice(4));
  assert.deepEqual([...seen].sort(), every.sort(), 'every check text is one the server can send');
  assert.equal(checkStepText({ id: 'server', code: 'ready', params: { models: ['a', 'b'] }, detail: '' }).detail, '준비됨. 불러온 모델: a, b.');
});

// Ellivien's two labels, faked just enough.
function herLabels() {
  const node = (text) => ({ textContent: text, dataset: {} });
  const nodes = {
    '.sidebar-action-btn[onclick*="createNewThread"]': node('New thread'),
    '.sidebar-settings > summary [data-i18n="displayContext"]': node('Display & context')
  };
  return { doc: { querySelector: (selector) => nodes[selector] || null }, newThread: nodes['.sidebar-action-btn[onclick*="createNewThread"]'], settings: nodes['.sidebar-settings > summary [data-i18n="displayContext"]'] };
}

test('in the Lab, “New thread” and “Display & context” say they are the Lab’s; outside, hers come back', () => {
  const { pod: p, context } = pod('en');
  const { renderHerLabels } = p._internals;
  const { doc, newThread, settings } = herLabels();
  renderHerLabels(doc);
  assert.equal(newThread.textContent, 'New thread', 'main chats: untouched');
  context.currentThreadId = 'lab1';
  renderHerLabels(doc);
  assert.equal(newThread.textContent, 'New Lab thread');
  assert.equal(settings.textContent, 'Lab settings');
  renderHerLabels(doc);
  assert.equal(newThread.textContent, 'New Lab thread', 'drawing again changes nothing');
  context.currentThreadId = 'main1';
  renderHerLabels(doc);
  assert.equal(newThread.textContent, 'New thread');
  assert.equal(settings.textContent, 'Display & context');
});

test('a language change inside the Lab: her page rewrites her labels, then the Lab ones come back, and hers return in the new language', () => {
  const { pod: p, context, setLanguage } = pod('en');
  const { renderHerLabels } = p._internals;
  const { doc, newThread, settings } = herLabels();
  context.currentThreadId = 'lab1';
  renderHerLabels(doc);
  // Her applyLanguage() runs first and writes her Spanish labels…
  setLanguage('es');
  newThread.textContent = 'Nueva conversación';
  settings.textContent = 'Pantalla y contexto';
  // …then the Pod draws again.
  renderHerLabels(doc);
  assert.equal(newThread.textContent, 'Nueva conversación del Laboratorio');
  assert.equal(settings.textContent, 'Ajustes del Laboratorio');
  context.currentThreadId = 'main1';
  renderHerLabels(doc);
  assert.equal(newThread.textContent, 'Nueva conversación', 'hers, in the new language');
  assert.equal(settings.textContent, 'Pantalla y contexto');
});

test('leaving the Lab after her page already rewrote the label leaves her text alone', () => {
  const { pod: p, context } = pod('en');
  const { renderHerLabels } = p._internals;
  const { doc, newThread } = herLabels();
  context.currentThreadId = 'lab1';
  renderHerLabels(doc);
  newThread.textContent = 'Neue Unterhaltung';
  context.currentThreadId = 'main1';
  renderHerLabels(doc);
  assert.equal(newThread.textContent, 'Neue Unterhaltung');
});

test('the server sends the details its messages need, so the page can translate them', async () => {
  const engines = require('../netlify/functions/_escape-pod/engines.cjs');
  const setting = require('../netlify/functions/_escape-pod/engine-setting.cjs');
  let error;
  try {
    engines.engineTarget('azure', {});
  } catch (caught) {
    error = caught;
  }
  const body = engines.errorBody(error);
  assert.equal(body.errorCode, 'azure_not_configured');
  assert.ok(Array.isArray(body.params.missing) && body.params.missing.length, 'which settings are missing');
  const warned = await setting.readEngineSetting({ AUTH_SESSION_SECRET: 'x' });
  assert.equal(warned.warningCode, 'store_not_configured');
});
