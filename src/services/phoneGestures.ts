// Three things a phone user expects that a browser popup does not do, installed
// only in the native app (main.tsx):
//
// 1. Return closes the keyboard. In a text field, a phone's Return key reads
//    "done" and puts the keyboard away. It does not submit a form or press a
//    button: in the extension Enter in a send's password presses Broadcast
//    (PasswordField's enterClicks), and on a phone one stray Return must never
//    send money. A field that should act on Return says so with its own
//    enterKeyHint ("go" on the two unlock screens), and is left alone.
//
// 2. A swipe from the left edge goes back: it presses the screen's own Back
//    button (the arrow at the top left, or onboarding's "Back"), so it does
//    exactly what that button does, and nothing where there is none. While a
//    modal is open, only a Back inside it counts. The page follows the finger.
//
// 3. On Android, its Back button or gesture closes what is open (a menu, a
//    dialog), else does the same press, and on a screen with no Back control
//    sends the app to the background (installBackButton).

const TEXT_INPUT_TYPES = new Set(['', 'text', 'password', 'search', 'email', 'number', 'url', 'tel']);

function isTextField(el: EventTarget | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (el instanceof HTMLTextAreaElement) return true;
  return el instanceof HTMLInputElement && TEXT_INPUT_TYPES.has((el.getAttribute('type') ?? '').toLowerCase());
}

export function installReturnClosesKeyboard(doc: Document): void {
  // A field with no hint of its own gets "done", so the key says what it does.
  doc.addEventListener(
    'focusin',
    (e) => {
      if (isTextField(e.target) && !e.target.hasAttribute('enterkeyhint')) e.target.setAttribute('enterkeyhint', 'done');
    },
    true,
  );
  // Capture, before React's handlers: they still run, but the press is
  // already handled (PasswordField's enterClicks checks defaultPrevented), and
  // the browser no longer submits the form.
  doc.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Enter' || e.isComposing || !isTextField(e.target)) return;
      if (e.target.getAttribute('enterkeyhint') !== 'done') return;
      e.preventDefault();
      const field = e.target;
      setTimeout(() => field.blur(), 0);
    },
    true,
  );
}

const shownOnScreen = (el: Element) => el.getClientRects().length > 0;

/** The Back button a swipe stands for, or null. */
export function findBackButton(doc: Document, shown: (el: Element) => boolean = shownOnScreen): HTMLButtonElement | null {
  const modals = [...doc.querySelectorAll('.overlay, [aria-modal="true"]')].filter(shown);
  const scope: ParentNode = modals.length > 0 ? modals[modals.length - 1] : doc;
  const usable = (b: HTMLButtonElement) => !b.disabled && shown(b);
  const arrow = [...scope.querySelectorAll<HTMLButtonElement>('button[aria-label="Back"]')].find(usable);
  if (arrow) return arrow;
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Back' && usable(b)) ?? null;
}

/** Offers Escape to what is open, at the field with the focus. A thing that closes on Escape says
 *  so by preventing the event, and each one in the app does. */
function tookEscape(doc: Document): boolean {
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  return !(doc.activeElement ?? doc.body).dispatchEvent(escape);
}

/** Android's Back (the button, or the swipe in from either edge). MainActivity asks the page with a
 *  `satori-back` event, and no plugin listener, which a page start would wipe. In turn: what closes
 *  on Escape closes; the Back control the screen shows is pressed; an open dialog gets the tap
 *  beside it that closes it (and keeps it open while it refuses). The page says it took the Back by
 *  preventing the event. Unanswered (nothing of these here, or the page still loading), Android
 *  sends the app to the background, as on any app's last screen. */
export function installBackButton(doc: Document, page: Window): void {
  page.addEventListener('satori-back', (e) => {
    if (tookEscape(doc)) return e.preventDefault();
    const back = findBackButton(doc);
    const dialog = [...doc.querySelectorAll<HTMLElement>('.overlay')].filter(shownOnScreen).pop();
    const press = back ?? dialog;
    if (!press) return;
    e.preventDefault();
    press.click();
  });
}

/** How near the left edge a swipe must start, and how far or fast it must go. */
const EDGE = 24;
const DECIDE = 10;
const COMMIT_SHARE = 0.33;
const COMMIT_SPEED = 0.5; // px per ms

export function installSwipeBack(doc: Document): void {
  const page = doc.getElementById('root');
  if (!page) return;
  const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  let startX = 0;
  let startY = 0;
  let startT = 0;
  let state: 'idle' | 'maybe' | 'dragging' = 'idle';
  let back: HTMLButtonElement | null = null;
  let dx = 0;

  const place = (x: number, animate: boolean) => {
    page.style.transition = animate ? 'transform 0.2s cubic-bezier(.2,.7,.3,1)' : 'none';
    page.style.transform = x > 0 ? `translateX(${x}px)` : '';
    page.style.boxShadow = x > 0 ? '-12px 0 24px rgba(0,0,0,0.45)' : '';
  };
  const settle = () => {
    page.style.transition = '';
    page.style.transform = '';
    page.style.boxShadow = '';
  };

  doc.addEventListener(
    'touchstart',
    (e) => {
      state = 'idle';
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      if (t.clientX > EDGE) return;
      startX = t.clientX;
      startY = t.clientY;
      startT = e.timeStamp;
      dx = 0;
      state = 'maybe';
    },
    { passive: true },
  );

  doc.addEventListener(
    'touchmove',
    (e) => {
      if (state === 'idle' || e.touches.length !== 1) return;
      const t = e.touches[0];
      const x = t.clientX - startX;
      const y = t.clientY - startY;
      if (state === 'maybe') {
        if (Math.abs(y) > DECIDE && Math.abs(y) > x) { state = 'idle'; return; }
        if (x < DECIDE) return;
        back = findBackButton(doc);
        if (!back) { state = 'idle'; return; }
        state = 'dragging';
      }
      e.preventDefault(); // the page does not scroll under a swipe back
      dx = Math.max(0, x);
      if (!reduced()) place(dx, false);
    },
    { passive: false },
  );

  const end = (e: TouchEvent) => {
    if (state !== 'dragging') { state = 'idle'; return; }
    state = 'idle';
    const width = page.clientWidth || window.innerWidth;
    const speed = dx / Math.max(1, e.timeStamp - startT);
    const button = back;
    back = null;
    const commit = dx > width * COMMIT_SHARE || (speed > COMMIT_SPEED && dx > 40);
    if (!commit || !button) { if (!reduced()) place(0, true); setTimeout(settle, 220); return; }
    if (reduced()) { settle(); button.click(); return; }
    place(width, true);
    setTimeout(() => {
      button.click();
      settle();
    }, 190);
  };
  doc.addEventListener('touchend', end, { passive: true });
  doc.addEventListener('touchcancel', () => { if (state === 'dragging') { place(0, true); setTimeout(settle, 220); } state = 'idle'; back = null; }, { passive: true });
}
