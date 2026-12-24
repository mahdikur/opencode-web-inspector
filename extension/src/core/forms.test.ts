import { describe, expect, it } from 'vitest';
import { normalizeQuestionForm, type QuestionForm } from '@inspector/protocol';
import { buildFormAnswer, initialFormResponses } from './forms';

// Shape returned by an OpenCode V2 `question` tool form (session.form.list / form.created).
const RAW_QUESTION_FORM = {
  id: 'frm_2a727dada0016CTGXKv6UfOdHn',
  sessionID: 'ses_d58dda420ffeJlzCNKwsPqiKHl',
  title: 'Questions',
  metadata: {
    kind: 'question',
    tool: { messageID: 'msg_2a727beff001SlwAIVmvXt8Lf4', id: 'call_1' },
  },
  fields: [
    {
      key: 'q0',
      title: 'Halaman target',
      description: 'Halaman mana yang ingin di-redesign mengikuti panduan 48-panduan-halaman-list-tabel-filter.md?',
      type: 'string',
      options: [
        {
          value: 'Permintaan Ambulans (Recommended)',
          label: 'Permintaan Ambulans (Recommended)',
          description: '/ambulance-requests — halaman dengan card-in-card',
        },
        { value: 'Data Pasien', label: 'Data Pasien', description: '/patients — halaman daftar pasien' },
        { value: 'Sebutkan halaman lain', label: 'Sebutkan halaman lain', description: 'Saya akan menyesuaikan' },
      ],
      custom: true,
    },
  ],
};

function questionForm(overrides: Partial<QuestionForm> = {}): QuestionForm {
  const form = normalizeQuestionForm(RAW_QUESTION_FORM);
  if (!form) throw new Error('fixture failed to normalize');
  return { ...form, ...overrides };
}

describe('normalizeQuestionForm', () => {
  it('maps an OpenCode question form into fields with options', () => {
    const form = normalizeQuestionForm(RAW_QUESTION_FORM)!;
    expect(form.id).toBe('frm_2a727dada0016CTGXKv6UfOdHn');
    expect(form.sessionID).toBe('ses_d58dda420ffeJlzCNKwsPqiKHl');
    expect(form.kind).toBe('question');
    expect(form.toolMessageId).toBe('msg_2a727beff001SlwAIVmvXt8Lf4');
    expect(form.fields).toHaveLength(1);
    const field = form.fields[0]!;
    expect(field.key).toBe('q0');
    expect(field.title).toBe('Halaman target');
    expect(field.required).toBe(true);
    expect(field.custom).toBe(true);
    expect(field.options?.map((o) => o.value)).toEqual([
      'Permintaan Ambulans (Recommended)',
      'Data Pasien',
      'Sebutkan halaman lain',
    ]);
  });

  it('drops hidden/external fields and invalid payloads', () => {
    const form = normalizeQuestionForm({
      id: 'frm_1',
      sessionID: 'ses_1',
      title: 'Questions',
      metadata: { kind: 'question' },
      fields: [
        { key: 'hidden', type: 'string', hidden: true, title: 'Secret' },
        { key: 'ext', type: 'external', url: 'https://example.test' },
        { key: 'name', type: 'string', title: 'Nama' },
      ],
    });
    expect(form?.fields.map((f) => f.key)).toEqual(['name']);
    expect(form?.fields[0]?.required).toBe(true);
    expect(normalizeQuestionForm({ id: 'frm_2', title: 'Tanpa sesi', fields: [] })).toBeNull();
    expect(normalizeQuestionForm(null)).toBeNull();
  });
});

describe('buildFormAnswer', () => {
  it('requires an answer for the question before allowing submit', () => {
    const form = questionForm();
    const responses = initialFormResponses(form);
    const result = buildFormAnswer(form, responses);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]).toContain('Halaman target');
  });

  it('sends the chosen option value', () => {
    const form = questionForm();
    const result = buildFormAnswer(form, { q0: 'Data Pasien' });
    expect(result).toEqual({ ok: true, answer: { q0: 'Data Pasien' } });
  });

  it('accepts a custom free-form answer when allowed', () => {
    const form = questionForm();
    const result = buildFormAnswer(form, { q0: '  /ambulance-requests/custom  ' });
    expect(result).toEqual({ ok: true, answer: { q0: '/ambulance-requests/custom' } });
  });

  it('rejects a free-form answer when the field only allows options', () => {
    const form = questionForm();
    form.fields[0]!.custom = false;
    const result = buildFormAnswer(form, { q0: 'Halaman lain' });
    expect(result.ok).toBe(false);
  });

  it('validates multiselect, number, integer and boolean fields', () => {
    const form: QuestionForm = {
      id: 'frm_types',
      sessionID: 'ses_1',
      title: 'Detail',
      fields: [
        {
          key: 'modules',
          type: 'multiselect',
          title: 'Modul',
          required: true,
          options: [
            { value: 'igd', label: 'IGD' },
            { value: 'farmasi', label: 'Farmasi' },
          ],
        },
        { key: 'retries', type: 'integer', title: 'Retry', required: true, min: 1, max: 5 },
        { key: 'threshold', type: 'number', title: 'Ambang', required: false },
        { key: 'notify', type: 'boolean', title: 'Notifikasi', default: true },
      ],
    };
    const initial = initialFormResponses(form);
    expect(initial).toEqual({ modules: [], retries: '', threshold: '', notify: true });

    const empty = buildFormAnswer(form, initial);
    expect(empty.ok).toBe(false);

    const invalid = buildFormAnswer(form, { modules: ['igd'], retries: '2.5', threshold: '', notify: false });
    expect(invalid.ok).toBe(false);

    const valid = buildFormAnswer(form, { modules: ['igd', 'farmasi'], retries: '3', threshold: '0.75', notify: true });
    expect(valid).toEqual({
      ok: true,
      answer: { modules: ['igd', 'farmasi'], retries: 3, threshold: 0.75, notify: true },
    });

    const optionalSkipped = buildFormAnswer(form, { modules: ['igd'], retries: '1', threshold: '', notify: false });
    expect(optionalSkipped).toEqual({
      ok: true,
      answer: { modules: ['igd'], retries: 1, notify: false },
    });
  });
});
