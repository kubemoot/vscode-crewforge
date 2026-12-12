/**
 * The script of CrewForge's dashboard pages (a crew, the crews overview, a fitness run).
 * The extension renders each page as HTML with every value escaped and posts it here;
 * this script only shows it and reports which button was pressed. It holds no state of
 * its own, so the extension stays the one place that decides what a button does.
 */
import type { PageHostMessage, PageMessage } from './pageProtocol';
import { reportErrors } from './reportErrors';
import { Keeper, observeSize, openKeys, openSections, ScrollPlace, type StateApi } from './keptState';
import { shownText } from './shown';
import { enableFocusTooltips } from './tooltip';

interface VsCodeApi extends StateApi {
  postMessage(message: PageMessage): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();
const root = document.getElementById('root') as HTMLElement;
const status = document.getElementById('status');
// The script started, so the notice the page shows when it never does can go.
document.getElementById('stuck')?.remove();

const keeper = new Keeper(vscode);
const place = new ScrollPlace(
  { visible: () => globalThis.innerHeight, top: () => globalThis.scrollY, set: (top) => globalThis.scrollTo(0, top), content: () => document.documentElement.scrollHeight },
  keeper,
  false,
);

/** What a render replaces: the page as it stood, so an unchanged page is left alone and a changed one keeps the place. */
let shownHtml: string | undefined;

/** A line or a block of text the person types in; a checkbox or radio button is not one. */
function isTextControl(el: unknown): el is HTMLInputElement | HTMLTextAreaElement {
  if (el instanceof HTMLTextAreaElement) return true;
  return el instanceof HTMLInputElement && el.type !== 'checkbox' && el.type !== 'radio';
}

/** The field being typed in, so a render can give it back as it was: its id, its live text, and where the cursor is. */
function fieldInUse(): { id: string; value: string; start: number | null; end: number | null } | undefined {
  const el = document.activeElement;
  if (!isTextControl(el) || !root.contains(el) || !el.id) return undefined;
  return { id: el.id, value: el.value, start: el.selectionStart, end: el.selectionEnd };
}

/** Puts the focus, and what was typed, back in the field that had them before the render replaced it. */
function giveBack(use: ReturnType<typeof fieldInUse>): void {
  const el = use && document.getElementById(use.id);
  if (!use || !isTextControl(el)) return;
  el.value = use.value;
  el.focus();
  if (use.start !== null && use.end !== null) el.setSelectionRange(use.start, use.end);
}

function show(html: string): void {
  // The first render after the page was built again takes what was kept; later ones keep what is on screen.
  const first = shownHtml === undefined;
  const open = first ? (keeper.read().open ?? []) : openKeys(root);
  if (html !== shownHtml) {
    if (!first) place.remember();
    const typing = fieldInUse();
    root.innerHTML = html;
    shownHtml = html;
    openSections(root, open);
    place.restore();
    giveBack(typing);
    if (first) focusFirst(root);
  }
  vscode.postMessage({ type: 'shown', text: shownText(root) });
}
globalThis.addEventListener('scroll', () => place.remember());
observeSize(document.documentElement, () => place.resized());
root.addEventListener(
  'toggle',
  () => {
    keeper.save({ open: openKeys(root) });
  },
  true,
);

reportErrors((message) => vscode.postMessage({ type: 'error', message }));

// VS Code's host frame forwards each extension message with this page's own origin; a
// message from any other origin came from another window and is ignored.
globalThis.addEventListener('message', (event: MessageEvent<PageHostMessage>) => {
  if (event.origin !== globalThis.origin) return;
  const message = event.data;
  if (message?.type === 'render' && typeof message.html === 'string') {
    show(message.html);
  } else if (message?.type === 'status' && typeof message.text === 'string' && status) {
    status.textContent = message.text;
    status.hidden = message.text === '';
  }
});

// A menu closes when an entry is chosen, when the page is clicked elsewhere, and on Escape.
function closeMenus(except?: HTMLElement): void {
  for (const menu of document.querySelectorAll<HTMLDetailsElement>('details.menu[open]')) {
    if (!except || !menu.contains(except) || except.closest('.menu-item')) menu.open = false;
  }
}
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  closeMenus();
  // A form page cancels on Escape, as a dialog does.
  root.querySelector<HTMLButtonElement>('button[data-cancel]')?.click();
});

document.addEventListener('click', (event) => {
  closeMenus(event.target as HTMLElement);
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-action]');
  if (!target || (target as HTMLButtonElement).disabled) return;
  event.preventDefault();
  vscode.postMessage({ type: 'action', action: target.dataset.action ?? '', arg: target.dataset.arg });
});

// A form field reports its name and value as it changes, so the extension is the one place that validates; Enter in a text field presses the primary button.
document.addEventListener('input', (event) => reportField(event.target as HTMLElement));
document.addEventListener('keydown', (event) => {
  const el = event.target as HTMLElement;
  if (event.key !== 'Enter' || !(el instanceof HTMLInputElement) || !el.dataset.field || el.type === 'checkbox' || el.type === 'radio') return;
  const primary = root.querySelector<HTMLButtonElement>('button.primary[data-action]');
  if (primary && !primary.disabled) primary.click();
});

function reportField(el: HTMLElement): void {
  const field = (el as HTMLInputElement).dataset?.field;
  if (!field || !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)) return;
  const value = el instanceof HTMLInputElement && el.type === 'checkbox' ? String(el.checked) : el.value;
  vscode.postMessage({ type: 'action', action: 'field', arg: JSON.stringify({ field, value }) });
}

// A radio button, a checkbox or a dropdown of a form reports when it changes; a text field already did as it was typed in.
document.addEventListener('change', (event) => {
  const el = event.target as HTMLElement;
  if ((el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox')) || el instanceof HTMLSelectElement) reportField(el);
});

// A dropdown reports its choice as the action's argument when it changes.
document.addEventListener('change', (event) => {
  const target = (event.target as HTMLElement).closest<HTMLSelectElement>('select[data-action]');
  if (target) vscode.postMessage({ type: 'action', action: target.dataset.action ?? '', arg: target.value });
});

enableFocusTooltips(document);
vscode.postMessage({ type: 'ready' });

/** Focuses the first control marked data-autofocus; one marked data-select also has its text selected, so typing replaces it. */
function focusFirst(from: ParentNode): void {
  const el = from.querySelector<HTMLElement>('[data-autofocus]');
  el?.focus();
  if (el instanceof HTMLInputElement && el.dataset.select !== undefined) el.select();
}
