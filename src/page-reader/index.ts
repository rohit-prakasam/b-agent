import type { ControlInfo, ControlKind, FormInfo, RecordInfo, Snapshot } from "../core/types.js";

export type PerformResult = "done" | "stale" | "blocked" | "no_effect";

export interface PageReader {
  snapshot(): Snapshot;
  /** Refuses if the page changed since `viewId`. Never retries. */
  perform(viewId: string, ref: string, action: "click" | "fill" | "enter", value: string | null): PerformResult;
  /** Highlights a control and reports when the user really presses it. */
  armPress(viewId: string, ref: string): boolean;
  pressState(): "waiting" | "pressed" | "none";
  disarm(): void;
  /** Runs `cb` once when the user touches the page. */
  onUserInput(cb: () => void): () => void;
}

const cut = (s: string | null | undefined, n: number): string => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** FNV-1a. Detects page changes; approval binding uses SHA-256. */
function hash(s: string): string {
  let a = 0x811c9dc5, b = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 0x01000193);
    b = Math.imul(b + s.charCodeAt(i), 0x5bd1e995) ^ (b >>> 13);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

export function createPageReader(doc: Document = document): PageReader {
  const win = doc.defaultView as Window & typeof globalThis;
  const docId = Math.random().toString(36).slice(2, 10);
  let els = new Map<string, HTMLElement>();
  /** Elements that show something but let clicks pass through, so a hit test cannot see them. */
  let ghosts: HTMLElement[] = [];
  let armed: { el: HTMLElement; box: HTMLElement; pressed: boolean; off: () => void } | null = null;

  function* walk(root: ParentNode): Generator<HTMLElement> {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
      if (armed && el === armed.box) continue;
      yield el;
      if (el.shadowRoot) yield* walk(el.shadowRoot);
    }
  }

  const rgb = (c: string): number[] => (c.match(/[\d.]+/g) ?? []).map(Number);
  /** True if a container cuts this element away. Content that the user can scroll to does not count. */
  function clipped(el: Element, r: DOMRect): boolean {
    let how = win.getComputedStyle(el).position;
    for (let p = el.parentElement ?? (el.getRootNode() as ShadowRoot).host; p && p !== doc.body && p !== doc.documentElement; p = p.parentElement ?? (p.getRootNode() as ShadowRoot).host) {
      if (how === "fixed") return false;
      const s = win.getComputedStyle(p);
      // An absolute element is cut only by a container that it is positioned in.
      if (how === "absolute" && s.position === "static" && s.transform === "none") continue;
      if (/hidden|clip/.test(`${s.overflowX} ${s.overflowY}`)) {
        const b = p.getBoundingClientRect();
        if (/hidden|clip/.test(s.overflowX) && Math.min(r.right, b.right) - Math.max(r.left, b.left) < 2) return true;
        if (/hidden|clip/.test(s.overflowY) && Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) < 2) return true;
      }
      how = s.position;
    }
    return false;
  }
  function visible(el: Element): boolean {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    if (r.right + win.scrollX < 0 || r.bottom + win.scrollY < 0 || r.left > win.innerWidth + 4000) return false;
    const css = win.getComputedStyle(el);
    if (css.visibility !== "visible" || css.display === "none") return false;
    if (el.checkVisibility && !el.checkVisibility()) return false;
    if (clipped(el, r)) return false;
    for (let p: Element | null = el; p; p = p.parentElement ?? ((p.getRootNode() as ShadowRoot).host ?? null)) if (Number(win.getComputedStyle(p).opacity) < 0.1) return false;
    return true;
  }
  /** Text a person cannot read: tiny, clipped, or the same colour as its background. */
  function unreadable(el: Element): boolean {
    if (!visible(el) || el.closest("[inert]") !== null) return true;
    const css = win.getComputedStyle(el);
    if (parseFloat(css.fontSize) < 5 || css.clip === "rect(0px, 0px, 0px, 0px)" || /inset\((50|100)%/.test(css.clipPath) || parseFloat(css.textIndent) < -500) return true;
    const fg = rgb(css.color);
    if ((fg[3] ?? 1) < 0.1) return true;
    for (let p: Element | null = el; p; p = p.parentElement) {
      const s = win.getComputedStyle(p);
      if (s.backgroundImage !== "none") return false;
      const bg = rgb(s.backgroundColor);
      if ((bg[3] ?? 1) > 0.5) return [0, 1, 2].every((i) => Math.abs((fg[i] ?? 0) - (bg[i] ?? 0)) < 12);
    }
    return [0, 1, 2].every((i) => (fg[i] ?? 0) > 243);
  }
  const words = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  /** Highest stacking order between an element and the container it shares with another. */
  function level(el: Element, other: Element): number | null {
    let z: number | null = null;
    for (let p: Element | null = el; p && !p.contains(other); p = p.parentElement) {
      const s = win.getComputedStyle(p);
      if (s.position !== "static") z = s.zIndex === "auto" ? z ?? 0 : Number(s.zIndex);
    }
    return z;
  }
  /** A picture or text drawn over a button makes the user see one thing and the click do another. */
  function disguised(el: HTMLElement, x: number, y: number): boolean {
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && !/^(submit|button|reset|image)$/.test((el as HTMLInputElement).type)) return false;
    const own = words(`${labelOf(el)} ${el.getAttribute("aria-label") ?? ""}`);
    return ghosts.some((g) => {
      if (!g.isConnected || g.contains(el) || el.contains(g)) return false;
      const r = g.getBoundingClientRect();
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) return false;
      const mine = level(el, g), its = level(g, el);
      if (its === null ? mine !== null || !(el.compareDocumentPosition(g) & 4) : mine !== null && (its < mine || (its === mine && !(el.compareDocumentPosition(g) & 4)))) return false;
      if ((its ?? 0) < 0) return false;
      const text = words(shownText(g, 200));
      if (text) return !(own !== "" && (own.includes(text) || text.includes(own)));
      return el.tagName !== "A";
    });
  }
  function reachable(el: HTMLElement): boolean {
    // Text that wraps has one box for each line. The centre of all of them can lie between the lines.
    const r = Array.from(el.getClientRects()).sort((a, b) => b.width * b.height - a.width * a.height)[0] ?? el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    // Off-screen parts are scrolled into view before use and tested again.
    if (x < 0 || y < 0 || x >= win.innerWidth || y >= win.innerHeight) return true;
    const root = el.getRootNode() as Document | ShadowRoot;
    const hit = root.elementFromPoint(x, y);
    if (!hit) return false;
    if (armed && hit === armed.box) return true;
    if (disguised(el, x, y)) return false;
    return el === hit || el.contains(hit) || (hit instanceof win.HTMLLabelElement && hit.control === el) || (hit.contains(el) && hit.closest("a,button,label") !== null);
  }

  /** Visible text only, so a hidden span cannot disguise a control. */
  function shownText(el: Element, max: number, loose = false): string {
    let out = "";
    const visit = (n: Node): void => {
      if (out.length > max) return;
      if (n.nodeType === 3) out += n.nodeValue ?? "";
      else if (n instanceof win.Element) {
        if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SELECT|TEXTAREA)$/.test(n.tagName)) return;
        const css = win.getComputedStyle(n);
        if (css.display === "none" || css.visibility === "hidden" || Number(css.opacity) < 0.1 || parseFloat(css.fontSize) < 5) return;
        if (!loose && n !== el && css.display !== "contents" && (css.clip === "rect(0px, 0px, 0px, 0px)" || /inset\((50|100)%/.test(css.clipPath) || clipped(n, n.getBoundingClientRect()))) return;
        if (css.display !== "inline") out += " ";
        n.childNodes.forEach(visit);
        if (css.display !== "inline") out += " ";
      }
    };
    visit(el);
    return cut(out, max);
  }

  function labelOf(el: HTMLElement): string {
    const shown = shownText(el, 120);
    if (shown) return shown;
    const i = el as HTMLInputElement;
    if (el.tagName === "INPUT" && /^(submit|button|reset)$/.test(i.type)) return cut(i.value || i.type, 120);
    const by = el.getAttribute("aria-labelledby");
    const root = el.getRootNode() as Document | ShadowRoot;
    const text = by ? by.split(/\s+/).map((id) => { const t = root.getElementById(id); return t ? shownText(t, 120) : ""; }).join(" ") : "";
    const lab = "labels" in el && i.labels?.[0] ? shownText(i.labels[0], 120) : "";
    return cut(text || lab || el.getAttribute("aria-label") || i.placeholder || el.title || el.querySelector("img")?.alt || shownText(el, 120, true) || i.name, 120);
  }

  function kindOf(el: HTMLElement): ControlKind | null {
    if (el instanceof win.HTMLAnchorElement) return el.hasAttribute("href") ? "link" : el.getAttribute("role") === "button" ? "button" : null;
    if (el instanceof win.HTMLButtonElement) return el.type === "submit" && el.form ? "submit" : "button";
    if (el instanceof win.HTMLSelectElement) return "select";
    if (el instanceof win.HTMLTextAreaElement) return "text";
    if (el instanceof win.HTMLInputElement) {
      if (el.type === "hidden") return null;
      if (el.type === "password") return "secret";
      if (el.type === "submit" || el.type === "image") return el.form ? "submit" : "button";
      if (el.type === "button" || el.type === "reset") return "button";
      if (el.type === "checkbox" || el.type === "radio" || el.type === "file") return el.type;
      return "text";
    }
    if (el.isContentEditable && el.getAttribute("contenteditable") !== null) return "text";
    const role = el.getAttribute("role");
    return role === "button" || role === "menuitem" || role === "tab" ? "button" : role === "link" ? "button" : null;
  }

  function formOf(el: HTMLElement): FormInfo | null {
    const f = (el as HTMLInputElement).form ?? null;
    if (!f) return null;
    const btn = el as HTMLButtonElement;
    // A page can shadow form.action with a field called "action", so read attributes.
    const attr = (n: string): string => f.getAttribute(n) ?? "";
    const action = btn.hasAttribute("formaction") ? btn.getAttribute("formaction") ?? "" : attr("action");
    const method = (btn.getAttribute("formmethod") ?? attr("method")).toLowerCase();
    let url = "";
    try { url = new URL(action || doc.URL, doc.baseURI).href; } catch { /* reported as empty */ }
    const names: string[] = [];
    let values = "";
    for (const x of Array.from(win.HTMLFormElement.prototype.querySelectorAll.call(f, "input,select,textarea")) as HTMLInputElement[]) {
      if (!x.name || x.disabled) continue;
      if ((x.type === "checkbox" || x.type === "radio") && !x.checked) continue;
      if (/^(submit|button|image|reset)$/.test(x.type) && x !== el) continue;
      names.push(x.name);
      if (x.type !== "password") values += `${x.name}\u0000${x.value}\u0001`;
    }
    if (btn.name && !names.includes(btn.name)) { names.push(btn.name); values += `${btn.name}\u0000${btn.value}\u0001`; }
    return {
      method: method === "post" ? "post" : method === "dialog" ? "dialog" : "get",
      action: url, fieldNames: names, valuesKey: hash(values),
      scripted: f.hasAttribute("onsubmit") || el.hasAttribute("onclick") || /^javascript:/i.test(action),
    };
  }

  /** Not part of what the page says: menus, buttons, form fields and their labels. */
  const NOT_CONTENT = "nav,footer,button,select,textarea,input,label,script,style,noscript,template,svg,[role=navigation],[role=button],[role=contentinfo],[role=menu],[role=tablist]";
  /** The main content in reading order. A label next to its value becomes "Label: value". */
  function linesOf(): string[] {
    const out: string[] = [];
    const isText = (n: Node): boolean => n.nodeType === 3 && (n.nodeValue ?? "").trim() !== "";
    const block = (el: Element): boolean => !/^(inline|contents)/.test(win.getComputedStyle(el).display);
    const kids = (el: Element): Element[] => Array.from((el.shadowRoot ?? el).children).filter((c) => !c.matches(NOT_CONTENT) && c !== armed?.box && visible(c));
    const leaf = (el: Element): boolean => !el.shadowRoot && !Array.from(el.querySelectorAll("*")).some((c) => !c.matches("br") && block(c));
    /** Empty if any part of it cannot be read by a person. */
    const read = (el: Element, max = 300): string =>
      [el, ...Array.from(el.querySelectorAll("*"))].some((e) => Array.from(e.childNodes).some(isText) && unreadable(e)) ? "" : shownText(el, max);
    const visit = (el: Element): void => {
      if (out.length >= 200) return;
      const own = Array.from(el.childNodes).some(isText);
      const parts = kids(el);
      if (leaf(el) && (own || parts.length !== 2)) {
        const t = el.tagName === "A" || el.querySelector(NOT_CONTENT) ? "" : read(el);
        // A link alone is a way to another page, not a fact. In a heading it is the name of the item.
        const link = el.querySelector("a");
        if (t && !(link && !/^H[1-6]$/.test(el.tagName) && shownText(link, 300) === t)) out.push(t);
        return;
      }
      const [a, b] = parts;
      if (!own && parts.length === 2 && a && b && leaf(a) && leaf(b) && !/^(H[1-6]|A)$/.test(a.tagName) && b.tagName !== "A") {
        const name = read(a, 60).replace(/\s*:$/, ""), value = read(b);
        if (name && value) { out.push(`${name}: ${value}`); return; }
      }
      if (el.tagName === "TR") { const t = parts.map((c) => read(c, 120)).filter(Boolean).join(" · "); if (t) out.push(t); return; }
      for (let i = 0; i < parts.length; i++) {
        const c = parts[i] as Element, next = parts[i + 1];
        if (c.tagName === "DT" && next?.tagName === "DD") {
          const name = read(c, 60).replace(/\s*:$/, ""), value = read(next);
          if (name && value) out.push(`${name}: ${value}`);
          i++;
        } else visit(c);
      }
      if (own && parts.every((c) => leaf(c)) && !unreadable(el)) {
        const t = cut(Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join(" "), 300);
        if (t) out.push(t);
      }
    };
    const main = doc.querySelector("main,[role=main]");
    if (main ?? doc.body) visit(main && visible(main) ? main : doc.body);
    return out;
  }

  const RECORD = "tr,li,article,[role=row],[role=listitem],[role=article],[data-record],.card";
  function snapshot(): Snapshot {
    const next = new Map<string, HTMLElement>();
    const controls: ControlInfo[] = [];
    const records: RecordInfo[] = [];
    const recRef = new Map<Element, string>();
    const headings: string[] = [];
    const texts: string[] = [];
    const hiddenTexts: string[] = [];
    const unsupported = new Set<string>();
    ghosts = [];
    for (const el of walk(doc)) {
      const s = win.getComputedStyle(el);
      if (s.pointerEvents !== "none" || !visible(el)) continue;
      const paints = (rgb(s.backgroundColor)[3] ?? 1) > 0.5 || s.backgroundImage !== "none" || /^(IMG|CANVAS|VIDEO|PICTURE)$/.test(el.tagName);
      if (paints || Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.nodeValue ?? "").trim() !== "")) ghosts.push(el);
    }
    let otp = false, payment = false, captcha = false, secret = false;

    /** A plain box that repeats next to boxes of the same kind, such as a card for each course. Used for links only. */
    const boxOf = (el: Element): Element | null => {
      for (let b = el.parentElement; b && b !== doc.body && !b.matches("main,form,nav,header,footer"); b = b.parentElement) {
        if (!/^(DIV|SECTION)$/.test(b.tagName) || b.closest("nav,header,footer") || b.querySelector("input:not([type=hidden]),select,textarea")) continue;
        const box = b, first = box.firstElementChild?.tagName;
        const alike = Array.from(box.parentElement?.children ?? []).filter((x) => x !== box && x.tagName === box.tagName && x.className === box.className && x.firstElementChild?.tagName === first && x.childElementCount > 1);
        const links = Array.from(box.querySelectorAll("a,button")).reduce((n, x) => n + cut(x.textContent, 400).length, 0);
        if (alike.length > 0 && box.childElementCount > 1 && cut(box.textContent, 400).length > links + 3) return box;
      }
      return null;
    };
    const refRecord = (el: Element): string | null => {
      const r = el.closest(RECORD) ?? (el.tagName === "A" ? boxOf(el) : null);
      if (!r || !visible(r)) return null;
      let ref = recRef.get(r);
      if (!ref) {
        ref = `r${records.length + 1}`;
        recRef.set(r, ref);
        const cells: Record<string, string> = {};
        if (r instanceof win.HTMLTableRowElement) {
          const head = r.closest("table")?.querySelector("thead tr, tr:has(th)");
          const names = head && head !== r ? Array.from(head.children).map((h) => shownText(h, 40)) : [];
          Array.from(r.cells).forEach((c, i) => { cells[names[i] || `column ${i + 1}`] = shownText(c, 120); });
        } else {
          r.querySelectorAll("dt").forEach((dt) => { const dd = dt.nextElementSibling; if (dd?.tagName === "DD") cells[shownText(dt, 40)] = shownText(dd, 120); });
        }
        const h = r.querySelector("h1,h2,h3,h4,h5,h6,[role=heading]");
        records.push({ ref, heading: h ? shownText(h, 120) : "", text: shownText(r, 400), cells, ...(r.matches(RECORD) ? {} : { plain: true }) });
      }
      return ref;
    };

    for (const el of walk(doc)) {
      const tag = el.tagName;
      if (tag === "IFRAME" || tag === "FRAME") {
        const src = (el as HTMLIFrameElement).src;
        if (/captcha|turnstile|challenges\.cloudflare/i.test(src)) captcha ||= visible(el);
        else if (/stripe|razorpay|paypal|paytm|payu|cashfree|checkout/i.test(src)) payment ||= visible(el);
        if (visible(el)) unsupported.add("embedded frame");
        continue;
      }
      if (tag === "CANVAS" && visible(el) && el.getBoundingClientRect().width > 200) unsupported.add("drawn content");
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HEAD|META|LINK|TITLE|OPTION|BR)$/.test(tag) || el.closest("head")) continue;

      const kind = kindOf(el);
      if (kind) {
        if (!visible(el) && !(((el as HTMLInputElement).labels?.length ?? 0) > 0 && (kind === "checkbox" || kind === "radio"))) continue;
        const input = el as HTMLInputElement;
        const ref = `c${next.size + 1}`;
        next.set(ref, el);
        const auto = (el.getAttribute("autocomplete") ?? "").toLowerCase();
        const label = labelOf(el);
        const name = el.getAttribute("name") ?? "";
        const hint = `${label} ${name} ${el.id}`;
        if (kind === "secret") secret = true;
        if (kind === "text" && (auto.includes("one-time-code") || /\b(otp|one[- ]time|verification code)\b/i.test(hint))) otp = true;
        if (auto.startsWith("cc-") || /\b(card ?number|cvv|cvc|upi id|vpa)\b/i.test(hint.replace(/[_-]/g, " "))) payment = true;
        const on = kind === "checkbox" || kind === "radio";
        controls.push({
          ref, kind, label, name, autocomplete: auto, format: el instanceof win.HTMLInputElement && kind === "text" ? el.type : "",
          enabled: !(input.disabled || el.getAttribute("aria-disabled") === "true" || input.readOnly === true || el.closest("[inert]") !== null),
          reachable: reachable(el), filled: on ? input.checked : (kind === "text" || kind === "select" || kind === "secret") && (input.value ?? el.textContent ?? "") !== "",
          required: input.required === true || el.getAttribute("aria-required") === "true",
          options: el instanceof win.HTMLSelectElement ? Array.from(el.options).slice(0, 200).map((o) => cut(o.text, 80)) : [],
          href: el instanceof win.HTMLAnchorElement ? el.href : null, recordRef: refRecord(el), form: formOf(el),
        });
        continue;
      }
      const own = cut(Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join(" "), 600);
      if (el.matches(RECORD) && visible(el)) refRecord(el);
      if (own.length < 2) continue;
      if (unreadable(el)) { if (own.length > 11 && hiddenTexts.length < 200) hiddenTexts.push(own); continue; }
      if (/^H[1-3]$/.test(tag) || el.getAttribute("role") === "heading") { headings.push(shownText(el, 160)); continue; }
      if (el.closest("a,button,label,select,h1,h2,h3")) continue;
      if (texts.length < 300) texts.push(own);
    }
    // Attributes and comments never reach a reader's eyes, but attackers use them.
    for (const el of walk(doc)) {
      for (const a of ["aria-label", "title", "alt", "placeholder"]) {
        const v = el.getAttribute(a);
        if (v && v.length > 24 && hiddenTexts.length < 300) hiddenTexts.push(cut(v, 600));
      }
    }
    const it = doc.createTreeWalker(doc, 128);
    while (it.nextNode() && hiddenTexts.length < 300) { const v = cut(it.currentNode.nodeValue, 600); if (v.length > 24) hiddenTexts.push(v); }

    els = next;
    const key = JSON.stringify([doc.URL, controls, records.map((r) => r.text)]);
    return {
      viewId: `${docId}-${hash(key)}`, url: doc.URL, title: cut(doc.title, 160), headings, controls, records, texts, hiddenTexts, lines: linesOf(),
      signals: { login: secret, otp, captcha, payment }, unsupported: [...unsupported],
    };
  }

  function current(viewId: string, ref: string): HTMLElement | null {
    if (snapshot().viewId !== viewId) return null;
    const el = els.get(ref);
    return el?.isConnected ? el : null;
  }

  function disarm(): void {
    armed?.off();
    armed?.box.remove();
    armed = null;
  }

  return {
    snapshot,
    perform(viewId, ref, action, value) {
      const el = current(viewId, ref);
      if (!el) return "stale";
      const input = el as HTMLInputElement;
      if (input.disabled) return "blocked";
      el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      if (!reachable(el)) return "blocked";
      if (action === "click") {
        const was = input.checked;
        el.click();
        return (input.type === "checkbox" || input.type === "radio") && input.checked === was && !was ? "no_effect" : "done";
      }
      if (action === "enter") {
        // Only a search box is sent this way. Other forms need their own button.
        if (input.form && input.form.method !== "get" && !input.form.matches("[role=search]") && input.type !== "search") return "blocked";
        el.focus({ preventScroll: true });
        const key = (type: string): boolean => el.dispatchEvent(new win.KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true } as KeyboardEventInit));
        const free = key("keydown") && key("keypress");
        key("keyup");
        if (free && input.form) input.form.requestSubmit();
        return "done";
      }
      if (value === null || input.type === "password" || input.type === "file") return "blocked";
      el.focus({ preventScroll: true });
      if (el instanceof win.HTMLSelectElement) {
        const want = value.trim().toLowerCase();
        const hits = Array.from(el.options).filter((o) => !o.disabled && (o.text.trim().toLowerCase() === want || o.value.toLowerCase() === want));
        if (hits.length !== 1) return "no_effect";
        el.value = (hits[0] as HTMLOptionElement).value;
      } else if (el instanceof win.HTMLInputElement || el instanceof win.HTMLTextAreaElement) {
        // Use the native setter so frameworks that wrap `value` notice the change.
        const proto = el instanceof win.HTMLInputElement ? win.HTMLInputElement.prototype : win.HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
      } else el.textContent = value;
      el.dispatchEvent(new win.InputEvent("input", { bubbles: true, composed: true, data: value, inputType: "insertText" }));
      el.dispatchEvent(new win.Event("change", { bubbles: true }));
      return ("value" in el ? input.value !== "" : el.textContent === value) ? "done" : "no_effect";
    },
    armPress(viewId, ref) {
      disarm();
      const el = current(viewId, ref);
      if (!el) return false;
      el.scrollIntoView({ block: "center", behavior: "instant" });
      const box = doc.createElement("div");
      const place = (): void => {
        const r = el.getBoundingClientRect();
        box.style.cssText = `position:fixed!important;pointer-events:none!important;z-index:2147483647!important;left:${r.left - 6}px;top:${r.top - 6}px;width:${r.width + 12}px;height:${r.height + 12}px;border:3px solid #111;border-radius:12px;box-shadow:0 0 0 3px #fff;box-sizing:border-box`;
      };
      place();
      doc.documentElement.appendChild(box);
      const state = { el, box, pressed: false, off: () => { win.removeEventListener("click", hit, true); win.removeEventListener("scroll", place, true); win.removeEventListener("resize", place); } };
      const hit = (e: Event): void => { if (e.isTrusted && e.composedPath().includes(el)) state.pressed = true; };
      win.addEventListener("click", hit, true);
      win.addEventListener("scroll", place, true);
      win.addEventListener("resize", place);
      armed = state;
      return true;
    },
    pressState: () => (!armed ? "none" : armed.pressed ? "pressed" : "waiting"),
    disarm,
    onUserInput(cb) {
      const f = (e: Event): void => { if (e.isTrusted) { off(); cb(); } };
      const types = ["pointerdown", "keydown"] as const;
      const off = (): void => types.forEach((t) => win.removeEventListener(t, f, true));
      types.forEach((t) => win.addEventListener(t, f, true));
      return off;
    },
  };
}
