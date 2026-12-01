import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { BookOpenText } from 'lucide-react';
import { useAuth } from '../../shared/auth/Auth';
import { ApiError, facilityPath, request } from '../../shared/api/client';
import type { GroundedAnswer, Order, Template } from '../../shared/api/types';
import { Badge, ErrorBox } from '../../shared/ui';

// RI-DEMO-001: read-only questions about published templates (institutional Q&A). Answers are
// never inserted into a report (owner decision D3).
export const MAX_TEMPLATES = 20;
const UNAVAILABLE = 'Local AI answer unavailable. Manual reporting is unaffected.';
const PROVIDERS: Record<string, string> = {
  ollama: 'Local model (Ollama)',
  'local-extractive': 'Local text matching (no model)',
  'azure-openai': 'Azure OpenAI',
  demo: 'Demo (simulated)',
};
export const providerLabel = (provider: string) => PROVIDERS[provider] ?? provider;

// Published templates of the order's modality are pre-selected, at most MAX_TEMPLATES.
export function defaultSelection(templates: Template[], order: Pick<Order, 'modality'>) {
  return templates
    .filter((t) => t.published && t.modality === order.modality)
    .slice(0, MAX_TEMPLATES)
    .map((t) => t.id);
}

export function TemplateQuestions({ order }: { order: Order }) {
  const { facilityId } = useAuth();
  const [question, setQuestion] = useState('');
  const [chosen, setChosen] = useState<string[] | null>(null);
  const templates = useQuery({
    queryKey: [facilityId, 'templates'],
    queryFn: () => request<Template[]>(facilityPath(facilityId, 'templates')),
  });
  const published = (templates.data ?? []).filter((t) => t.published);
  const selected = chosen ?? defaultSelection(published, order);
  const ask = useMutation({
    mutationFn: (body: { question: string; documentIds: string[] }) =>
      request<GroundedAnswer>(facilityPath(facilityId, 'knowledge/answers'), 'POST', body),
  });
  const toggle = (id: string) =>
    setChosen(selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id]);
  const trimmed = question.trim();
  const tooMany = selected.length > MAX_TEMPLATES;
  const answer = ask.data;
  const citations = answer?.citations ?? [];
  return (
    <section className="panel template-questions" aria-labelledby="template-questions-title">
      <div className="ai-heading">
        <BookOpenText size={21} />
        <div>
          <h3 id="template-questions-title">Ask about approved templates</h3>
          <p>
            Answers come only from the selected templates. Not clinical advice; verify before use.
          </p>
        </div>
      </div>
      {templates.error && <ErrorBox error={templates.error} />}
      {templates.data && !published.length && (
        <p>No published templates are available in this facility.</p>
      )}
      {published.length > 0 && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (trimmed.length < 2 || !selected.length || tooMany) return;
            ask.mutate({ question: trimmed, documentIds: selected });
          }}
        >
          <fieldset disabled={ask.isPending}>
            <legend>
              Templates to search ({selected.length} of at most {MAX_TEMPLATES})
            </legend>
            {published.map((t) => (
              <label key={t.id} className="check-label">
                <input
                  type="checkbox"
                  checked={selected.includes(t.id)}
                  onChange={() => toggle(t.id)}
                />
                {t.name} · {t.modality} · {t.bodyRegion} · {t.language} · v{t.version}
              </label>
            ))}
            {tooMany && <p className="field-error">Select at most {MAX_TEMPLATES} templates.</p>}
            <label>
              Question
              <textarea
                required
                minLength={2}
                maxLength={2000}
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
              />
            </label>
            <button
              className="primary"
              disabled={trimmed.length < 2 || !selected.length || tooMany}
            >
              Ask
            </button>
          </fieldset>
        </form>
      )}
      <div aria-live="polite">
        {ask.isPending && <p role="status">Searching the selected templates…</p>}
        {ask.error &&
          (ask.error instanceof ApiError && ask.error.status === 503 ? (
            <p className="field-error" role="alert">
              {UNAVAILABLE}
            </p>
          ) : (
            <ErrorBox error={ask.error} />
          ))}
        {answer && (
          <section className="template-answer" aria-label="Answer">
            <div className="actions">
              <Badge tone={answer.grounded ? 'blue' : 'orange'}>
                {answer.grounded ? 'Answer from selected templates' : 'No supporting evidence'}
              </Badge>
              <Badge>{providerLabel(answer.provider ?? 'unknown')}</Badge>
            </div>
            <p className="template-answer-text">{answer.answer ?? ''}</p>
            {citations.length > 0 && (
              <>
                <h4>Sources</h4>
                <ol>
                  {citations.map((c) => (
                    <li key={c.documentId + ':' + c.chunkNumber}>
                      <strong>{c.title}</strong>
                      <span> — {c.excerpt}</span>
                    </li>
                  ))}
                </ol>
              </>
            )}
          </section>
        )}
      </div>
    </section>
  );
}
