import { useEffect, useMemo, useState } from 'react';
import type { QuestionField, QuestionForm } from '@inspector/protocol';
import { selectActiveSession, useInspector } from '../../app/store';
import { buildFormAnswer, initialFormResponses, type FormResponseValue, type FormResponses } from '../../core/forms';
import { CheckIcon, QuestionIcon, SendIcon } from './Icons';

/** Pending OpenCode V2 forms for the active session (the `question` tool is the common one). */
export function QuestionStack() {
  const forms = useInspector((s) => s.pendingForms);
  const session = useInspector(selectActiveSession);
  if (!session || forms.length === 0) return null;
  return (
    <div className="question-stack" aria-live="polite">
      {forms.map((form) => (
        <QuestionCard key={form.id} form={form} />
      ))}
    </div>
  );
}

function QuestionCard({ form }: { form: QuestionForm }) {
  const replyForm = useInspector((s) => s.replyForm);
  const cancelForm = useInspector((s) => s.cancelForm);
  const [responses, setResponses] = useState<FormResponses>(() => initialFormResponses(form));
  const [busy, setBusy] = useState<'reply' | 'cancel' | null>(null);

  // A refreshed definition for the same form should not keep stale local answers.
  useEffect(() => {
    setResponses(initialFormResponses(form));
  }, [form.id]);

  const validation = useMemo(() => buildFormAnswer(form, responses), [form, responses]);
  const isQuestion = form.kind === 'question';
  const singleField = form.fields.length === 1 ? form.fields[0]! : null;
  const heading = singleField
    ? singleField.title || (isQuestion ? 'Pertanyaan' : form.title || 'OpenCode butuh jawaban')
    : isQuestion
      ? 'Beberapa pertanyaan'
      : form.title || 'OpenCode butuh jawaban';
  const description = singleField ? singleField.description : undefined;
  const eyebrow = isQuestion ? 'OpenCode bertanya' : 'OpenCode butuh jawaban';
  const hint = validation.ok ? undefined : validation.issues[0];

  const setValue = (key: string, value: FormResponseValue) => {
    setResponses((previous) => ({ ...previous, [key]: value }));
  };

  const handleReply = async () => {
    if (busy || !validation.ok) return;
    setBusy('reply');
    try {
      await replyForm(form.id, validation.answer);
    } finally {
      setBusy(null);
    }
  };

  const handleCancel = async () => {
    if (busy) return;
    setBusy('cancel');
    try {
      await cancelForm(form.id, 'Dilewati dari OpenCode Inspector');
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="question-card" aria-label="Pertanyaan dari OpenCode">
      <div className="question-head">
        <span className="question-icon" aria-hidden="true">
          <QuestionIcon size={15} />
        </span>
        <div className="question-heading">
          <span className="question-eyebrow">{eyebrow}</span>
          <strong className="question-title">{heading}</strong>
          {description ? <p className="question-desc">{description}</p> : null}
        </div>
      </div>

      <div className="question-fields">
        {form.fields.map((field) => (
          <FieldControl
            key={field.key}
            field={field}
            value={responses[field.key]}
            showHeading={!singleField}
            onChange={(value) => setValue(field.key, value)}
          />
        ))}
      </div>

      <div className="question-actions">
        <button
          type="button"
          className="btn ghost small"
          disabled={busy !== null}
          title="Lewati pertanyaan ini"
          onClick={() => void handleCancel()}
        >
          {busy === 'cancel' ? <span className="spinner tiny" /> : null}
          Lewati
        </button>
        <button
          type="button"
          className="btn primary small question-submit"
          disabled={busy !== null || !validation.ok}
          title={validation.ok ? 'Kirim jawaban ke OpenCode' : hint}
          onClick={() => void handleReply()}
        >
          {busy === 'reply' ? <span className="spinner tiny dark" /> : <SendIcon size={13} />}
          Kirim jawaban
        </button>
      </div>
    </section>
  );
}

function FieldControl(props: {
  field: QuestionField;
  value: FormResponseValue | undefined;
  showHeading: boolean;
  onChange: (value: FormResponseValue) => void;
}) {
  const { field, value, showHeading, onChange } = props;
  const options = field.options ?? [];
  const isBoolean = field.type === 'boolean';
  const multi = field.type === 'multiselect';
  const numeric = field.type === 'number' || field.type === 'integer';
  const hasOptions = options.length > 0;
  const text = typeof value === 'string' ? value : '';
  const chosen = Array.isArray(value) ? value : [];
  const showTextInput = (hasOptions && field.custom === true && !multi) || (!hasOptions && !isBoolean && !multi);
  const groupLabel = field.title || field.description || field.key;

  return (
    <div className="question-field">
      {showHeading && field.title ? <span className="question-field-title">{field.title}</span> : null}
      {showHeading && field.description ? <p className="question-field-desc">{field.description}</p> : null}

      {isBoolean ? (
        <div className="question-options" role="group" aria-label={groupLabel}>
          {[true, false].map((flag) => {
            const active = value === flag;
            return (
              <button
                key={String(flag)}
                type="button"
                className={`question-option ${active ? 'selected' : ''}`}
                aria-pressed={active}
                onClick={() => onChange(flag)}
              >
                <span className="question-mark" aria-hidden="true">
                  {active ? <CheckIcon size={10} /> : null}
                </span>
                <span className="question-option-body">
                  <span className="question-option-label">{flag ? 'Ya' : 'Tidak'}</span>
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      {!isBoolean && hasOptions ? (
        <div className="question-options" role="group" aria-label={groupLabel}>
          {options.map((option) => {
            const active = multi ? chosen.includes(option.value) : text === option.value;
            return (
              <button
                key={option.value}
                type="button"
                className={`question-option ${multi ? 'multi' : ''} ${active ? 'selected' : ''}`}
                aria-pressed={active}
                onClick={() => {
                  if (!multi) {
                    onChange(option.value);
                    return;
                  }
                  onChange(active ? chosen.filter((entry) => entry !== option.value) : [...chosen, option.value]);
                }}
              >
                <span className={`question-mark ${multi ? 'square' : ''}`} aria-hidden="true">
                  {active ? <CheckIcon size={10} /> : null}
                </span>
                <span className="question-option-body">
                  <span className="question-option-label">{option.label}</span>
                  {option.description ? <span className="question-option-desc">{option.description}</span> : null}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      {showTextInput ? (
        <input
          className="question-input"
          type={numeric ? 'number' : 'text'}
          inputMode={numeric ? (field.type === 'integer' ? 'numeric' : 'decimal') : undefined}
          value={text}
          onChange={(event) => onChange(event.target.value)}
          placeholder={field.placeholder ?? (hasOptions ? 'Atau tulis jawaban lain…' : 'Tulis jawaban…')}
          aria-label={groupLabel}
        />
      ) : null}
    </div>
  );
}
