import { describe, expect, it } from 'vitest';
import { buildElementContext, buildPrompt, elementFingerprint } from './context';
import type { SelectedElement, SidebarSession } from './types';

function element(overrides: Partial<SelectedElement> = {}): SelectedElement {
  return {
    tag: 'section',
    id: 'hero',
    classes: ['hero', 'is-large', 'dark'],
    selector: '#hero',
    textPreview: 'Bangun toko online lebih cepat',
    attributes: {},
    rect: { x: 0, y: 0, width: 1200, height: 480 },
    pageUrl: 'http://localhost:5173/',
    pageTitle: 'Toko Demo',
    screenshot: 'data:image/jpeg;base64,AAAA',
    component: { name: 'HeroSection', sourceFile: 'src/components/HeroSection.jsx', line: 12 },
    capturedAt: 1000,
    ...overrides,
  };
}

function session(overrides: Partial<SidebarSession> = {}): Pick<SidebarSession, 'selectedElements' | 'lastSentElementFingerprint' | 'handoffSummary'> {
  return {
    selectedElements: [],
    lastSentElementFingerprint: null,
    handoffSummary: null,
    ...overrides,
  };
}

describe('elementFingerprint', () => {
  it('changes when selector, page or component changes', () => {
    const base = elementFingerprint(element());
    expect(base).toBeTruthy();
    expect(elementFingerprint(element({ selector: '#other' }))).not.toBe(base);
    expect(elementFingerprint(element({ pageUrl: 'http://localhost:5173/about' }))).not.toBe(base);
    expect(elementFingerprint(element({ component: null }))).not.toBe(base);
    expect(elementFingerprint(null)).toBeNull();
  });
});

describe('buildElementContext', () => {
  it('includes selector, tag, text and component source hints', () => {
    const text = buildElementContext(element());
    expect(text).toContain('<element_context>');
    expect(text).toContain('Selector CSS: `#hero`');
    expect(text).toContain('<section#hero.hero.is-large.dark>');
    expect(text).toContain('HeroSection (src/components/HeroSection.jsx:12)');
    expect(text).toContain('Bangun toko online lebih cepat');
    expect(text).toContain('</element_context>');
  });

  it('numbers multiple selected elements and reports their selectors in metadata', () => {
    const a = element();
    const b = element({ selector: '#hero .cta', tag: 'button', id: null, classes: ['cta'] });
    const built = buildPrompt({ userText: 'Samakan keduanya', session: session({ selectedElements: [a, b] }) });
    expect(built.text).toContain('## Elemen 1');
    expect(built.text).toContain('## Elemen 2');
    expect(built.text).toContain('Selector CSS: `#hero .cta`');
    expect(built.meta.elementSelector).toBe('#hero');
    expect(built.meta.elementSelectors).toEqual(['#hero', '#hero .cta']);
  });

  it('attaches screenshots for every selected element', () => {
    const a = element();
    const b = element({ selector: '#hero .cta', tag: 'button', id: null });
    const built = buildPrompt({ userText: 'x', session: session({ selectedElements: [a, b] }), attachScreenshot: true });
    expect(built.files.map((file) => file.name)).toEqual(['selected-element-1-section.jpg', 'selected-element-2-button.jpg']);
    expect(built.meta.screenshotAttached).toBe(true);
  });

  it('includes pasted/dropped composer images as files with an attachment count', () => {
    const attachment = {
      id: 'img_1',
      name: 'clip.png',
      mime: 'image/png',
      dataUrl: 'data:image/png;base64,AAAA',
      size: 22,
    };
    const built = buildPrompt({ userText: 'Lihat gambar', session: session(), attachments: [attachment] });
    expect(built.files).toEqual([
      {
        uri: attachment.dataUrl,
        name: 'clip.png',
        description: 'Lampiran gambar clip.png',
      },
    ]);
    expect(built.meta.attachmentCount).toBe(1);
  });
});

describe('buildPrompt', () => {
  it('sends only the instruction when there is no context', () => {
    const built = buildPrompt({ userText: '  Ubah spacing  ', session: session() });
    expect(built.text).toBe('Ubah spacing');
    expect(built.files).toEqual([]);
    expect(built.meta).toEqual({});
    expect(built.contextIncluded).toBe(false);
    expect(built.usedHandoff).toBe(false);
  });

  it('prepends element context once and remembers the fingerprint', () => {
    const el = element();
    const first = buildPrompt({ userText: 'Ubah spacing card', session: session({ selectedElements: [el] }) });
    expect(first.contextIncluded).toBe(true);
    expect(first.fingerprintToStore).toBe(elementFingerprint(el));
    expect(first.meta.elementSelector).toBe('#hero');
    expect(first.text).toContain('<element_context>');
    expect(first.text.endsWith('Ubah spacing card')).toBe(true);

    // Next turn with the same element: no repeated DOM context.
    const second = buildPrompt({
      userText: 'Sekarang untuk mobile',
      session: session({ selectedElements: [el], lastSentElementFingerprint: first.fingerprintToStore! }),
    });
    expect(second.contextIncluded).toBe(false);
    expect(second.text).toBe('Sekarang untuk mobile');
    expect(second.text).not.toContain('<element_context>');

    // A different element is a delta again.
    const third = buildPrompt({
      userText: 'Perbaiki tombol ini',
      session: session({ selectedElements: [element({ selector: '#hero .cta' })], lastSentElementFingerprint: first.fingerprintToStore! }),
    });
    expect(third.contextIncluded).toBe(true);
    expect(third.text).toContain('Selector CSS: `#hero .cta`');
  });

  it('prepends a handoff block once with metadata', () => {
    const built = buildPrompt({
      userText: 'Lanjutkan',
      session: session({ handoffSummary: 'Judul: Redesign Homepage\nFile: src/Hero.jsx' }),
    });
    expect(built.usedHandoff).toBe(true);
    expect(built.meta.handoff).toBe(true);
    expect(built.text).toContain('<session_handoff>');
    expect(built.text).toContain('src/Hero.jsx');
    expect(built.text.indexOf('</session_handoff>')).toBeLessThan(built.text.indexOf('Lanjutkan'));
  });

  it('orders handoff, element context, extra context, then instruction', () => {
    const built = buildPrompt({
      userText: 'Instruksi',
      session: session({ selectedElements: [element()], handoffSummary: 'ringkasan' }),
      extraContext: 'Branch: feature/hero',
    });
    const order = ['<session_handoff>', '<element_context>', '<additional_context>', 'Instruksi'].map((token) =>
      built.text.indexOf(token),
    );
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(built.meta.extraContext).toBe(true);
  });

  it('attaches the screenshot as a data-url file only when requested', () => {
    const el = element();
    const noAttach = buildPrompt({ userText: 'x', session: session({ selectedElements: [el] }), attachScreenshot: false });
    expect(noAttach.files).toEqual([]);
    expect(noAttach.meta.screenshotAttached).toBeUndefined();

    const attached = buildPrompt({ userText: 'x', session: session({ selectedElements: [el] }), attachScreenshot: true });
    expect(attached.files).toHaveLength(1);
    expect(attached.files[0]).toMatchObject({ uri: el.screenshot, name: 'selected-element-section.jpg' });
    expect(attached.files[0]!.description).toContain('#hero');
    expect(attached.meta.screenshotAttached).toBe(true);

    const withoutShot = buildPrompt({
      userText: 'x',
      session: session({ selectedElements: [element({ screenshot: null })] }),
      attachScreenshot: true,
    });
    expect(withoutShot.files).toEqual([]);
    expect(withoutShot.meta.screenshotAttached).toBeUndefined();
  });
});
