import { describe, expect, it } from 'vitest';
import { normalizeSelection, toSessionElement } from './pickerControl';

const RAW = {
  tag: 'section',
  id: 'hero',
  classes: ['hero', 'compact'],
  selector: '#hero',
  textPreview: 'Toko Demo',
  attributes: { role: 'banner' },
  rect: { x: 10, y: 20, width: 300, height: 120 },
  viewport: { width: 1280, height: 800, dpr: 1 },
  pageUrl: 'http://localhost:5199/',
  pageTitle: 'Toko Demo',
  screenshot: null,
  component: null,
  capturedAt: 1700000000000,
  tabId: 42,
  receivedAt: 1700000000500,
};

describe('selection tab persistence', () => {
  it('keeps the originating tabId when normalizing a selection', () => {
    const normalized = normalizeSelection(RAW);
    expect(normalized?.tabId).toBe(42);
  });

  it('keeps tabId on the session element so the processing highlight can find the tab later', () => {
    const normalized = normalizeSelection(RAW)!;
    const element = toSessionElement(normalized);
    expect(element.tabId).toBe(42);
    expect(element.selector).toBe('#hero');
  });

  it('drops only the transient receivedAt field', () => {
    const normalized = normalizeSelection(RAW)!;
    const element = toSessionElement(normalized);
    expect(Object.prototype.hasOwnProperty.call(element, 'receivedAt')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(element, 'tabId')).toBe(true);
  });

  it('leaves tabId unset when the selection did not come from a tab', () => {
    const { tabId: _tabId, ...withoutTab } = RAW;
    const normalized = normalizeSelection(withoutTab);
    expect(normalized?.tabId).toBeUndefined();
    expect(toSessionElement(normalized!).tabId).toBeUndefined();
  });
});
