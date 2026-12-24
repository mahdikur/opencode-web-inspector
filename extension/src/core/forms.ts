import type { FormAnswer, QuestionField, QuestionForm } from '@inspector/protocol';

export type FormResponseValue = string | boolean | string[];
export type FormResponses = Record<string, FormResponseValue>;

export type FormValidation = { ok: true; answer: FormAnswer } | { ok: false; issues: string[] };

/** Starting values for the answer form (defaults from the form definition). */
export function initialFormResponses(form: QuestionForm): FormResponses {
  const responses: FormResponses = {};
  for (const field of form.fields) {
    if (field.type === 'boolean') {
      responses[field.key] = typeof field.default === 'boolean' ? field.default : false;
    } else if (field.type === 'multiselect') {
      responses[field.key] = Array.isArray(field.default)
        ? field.default.filter((value): value is string => typeof value === 'string')
        : [];
    } else {
      responses[field.key] =
        typeof field.default === 'string' || typeof field.default === 'number' ? String(field.default) : '';
    }
  }
  return responses;
}

function fieldLabel(field: QuestionField): string {
  return field.title || field.description || field.key;
}

/**
 * Validates the current responses and converts them into the answer map the
 * OpenCode form API expects. Optional fields left blank are omitted.
 */
export function buildFormAnswer(form: QuestionForm, responses: FormResponses): FormValidation {
  const answer: FormAnswer = {};
  const issues: string[] = [];

  for (const field of form.fields) {
    const raw = responses[field.key];
    const label = fieldLabel(field);

    if (field.type === 'boolean') {
      answer[field.key] = typeof raw === 'boolean' ? raw : false;
      continue;
    }

    if (field.type === 'multiselect') {
      const chosen = Array.isArray(raw) ? raw.filter((value): value is string => typeof value === 'string') : [];
      const allowed = field.options?.length ? new Set(field.options.map((option) => option.value)) : null;
      const values = allowed ? chosen.filter((value) => allowed.has(value)) : chosen;
      const minimum = Math.max(field.required ? 1 : 0, field.minItems ?? 0);
      if (values.length < minimum) {
        issues.push(
          minimum <= 1 ? `${label}: pilih minimal satu jawaban.` : `${label}: pilih minimal ${minimum} jawaban.`,
        );
        continue;
      }
      if (field.maxItems !== undefined && values.length > field.maxItems) {
        issues.push(`${label}: pilih paling banyak ${field.maxItems} jawaban.`);
        continue;
      }
      if (values.length > 0) answer[field.key] = values;
      continue;
    }

    const text = typeof raw === 'string' ? raw.trim() : '';

    if (field.type === 'number' || field.type === 'integer') {
      if (!text) {
        if (field.required) issues.push(`${label}: angka wajib diisi.`);
        continue;
      }
      const value = Number(text);
      if (!Number.isFinite(value)) {
        issues.push(`${label}: masukkan angka yang valid.`);
        continue;
      }
      if (field.type === 'integer' && !Number.isInteger(value)) {
        issues.push(`${label}: masukkan bilangan bulat.`);
        continue;
      }
      if (field.min !== undefined && value < field.min) {
        issues.push(`${label}: nilai minimal ${field.min}.`);
        continue;
      }
      if (field.max !== undefined && value > field.max) {
        issues.push(`${label}: nilai maksimal ${field.max}.`);
        continue;
      }
      answer[field.key] = value;
      continue;
    }

    if (!text) {
      if (field.required) issues.push(`${label}: jawaban wajib diisi.`);
      continue;
    }
    if (field.options?.length && !field.custom && !field.options.some((option) => option.value === text)) {
      issues.push(`${label}: pilih salah satu opsi.`);
      continue;
    }
    answer[field.key] = text;
  }

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, answer };
}
