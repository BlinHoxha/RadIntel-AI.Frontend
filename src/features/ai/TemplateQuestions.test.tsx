import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/setup';
import { facilityId } from '../../test/mocks/handlers';
import { clearCredentials, facilityPath, request, setCredentials } from '../../shared/api/client';
import type { Order, Template } from '../../shared/api/types';
import { defaultSelection, MAX_TEMPLATES, TemplateQuestions } from './TemplateQuestions';

vi.mock('../../shared/auth/Auth', () => ({ useAuth: () => ({ facilityId }) }));

const answers = '/api/v1/facilities/' + facilityId + '/knowledge/answers';
const ctChest = {
  id: '20000000-0000-4000-8000-000000000001',
  concurrencyToken: '30000000-0000-4000-8000-000000000001',
  createdAt: Date.UTC(2026, 0, 1),
  facilityId,
  patientId: '20000000-0000-4000-8000-000000000100',
  modality: 'CT',
  bodyRegion: 'Chest',
  referral: 'Synthetic',
  priority: 'Routine',
  status: 'Acquired',
  assignedTo: null,
} as Order;

function mount(order: Order = ctChest) {
  setCredentials('synthetic-demo', () => {});
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <TemplateQuestions order={order} />
    </QueryClientProvider>,
  );
}
afterEach(() => clearCredentials());

describe('template questions', () => {
  it('pre-selects published templates of the order modality, at most 20', () => {
    const make = (n: number, modality: string, published = true) =>
      ({ id: 't' + n, modality, published }) as Template;
    const list = [make(1, 'CT'), make(2, 'MR'), make(3, 'CT', false)];
    expect(defaultSelection(list, { modality: 'CT' })).toEqual(['t1']);
    const many = Array.from({ length: 25 }, (_, n) => make(n, 'CT'));
    expect(defaultSelection(many, { modality: 'CT' })).toHaveLength(MAX_TEMPLATES);
  });

  it('asks the demo API and shows the simulated answer, sources and notice', async () => {
    mount();
    expect(screen.getByText(/Not clinical advice; verify before use/)).toBeVisible();
    const chest = await screen.findByRole('checkbox', { name: /Structured chest report/ });
    expect(chest).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Structured brain report/ })).not.toBeChecked();
    await userEvent.type(screen.getByLabelText('Question'), 'Which sections are required?');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    const answer = await screen.findByRole('region', { name: 'Answer' });
    expect(within(answer).getByText('Demo (simulated)')).toBeVisible();
    expect(within(answer).getByText('Answer from selected templates')).toBeVisible();
    expect(within(answer).getByText(/Clinical indication/, { selector: 'p' })).toBeVisible();
    expect(within(answer).getByText('Structured chest report')).toBeVisible();
  });

  it('shows the no-evidence state', async () => {
    server.use(
      http.post(answers, () =>
        HttpResponse.json({
          answer: 'I could not find sufficient evidence in the authorized documents.',
          grounded: false,
          provider: 'none',
          citations: [],
        }),
      ),
    );
    mount();
    await screen.findByRole('checkbox', { name: /Structured chest report/ });
    await userEvent.type(screen.getByLabelText('Question'), 'Unrelated question');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    const answer = await screen.findByRole('region', { name: 'Answer' });
    expect(within(answer).getByText('No supporting evidence')).toBeVisible();
    expect(within(answer).queryByText('Sources')).toBeNull();
  });

  it('shows the unavailable message on 503 without provider details', async () => {
    server.use(
      http.post(answers, () =>
        HttpResponse.json(
          { title: 'Feature unavailable', detail: 'Local AI answer unavailable.' },
          { status: 503 },
        ),
      ),
    );
    mount();
    await screen.findByRole('checkbox', { name: /Structured chest report/ });
    await userEvent.type(screen.getByLabelText('Question'), 'Which sections are required?');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Local AI answer unavailable. Manual reporting is unaffected.',
    );
  });

  it('uses the shared error message for other failures', async () => {
    server.use(http.post(answers, () => HttpResponse.json({}, { status: 403 })));
    mount();
    await screen.findByRole('checkbox', { name: /Structured chest report/ });
    await userEvent.type(screen.getByLabelText('Question'), 'Which sections are required?');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have permission for this action.',
    );
  });

  it('cannot ask without a template or a question', async () => {
    mount({ ...ctChest, modality: 'US' } as Order);
    await screen.findByRole('checkbox', { name: /Structured chest report/ });
    const ask = screen.getByRole('button', { name: 'Ask' });
    expect(ask).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Question'), 'Which sections are required?');
    expect(ask).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox', { name: /Structured chest report/ }));
    expect(ask).toBeEnabled();
  });

  it('demo API bounds the raw template list like the API (21 duplicates are rejected)', async () => {
    setCredentials('synthetic-demo', () => {});
    const templates = await request<Template[]>(facilityPath(facilityId, 'templates'));
    const id = templates.find((t) => t.published)!.id;
    const ask = (documentIds: string[]) =>
      request(facilityPath(facilityId, 'knowledge/answers'), 'POST', {
        question: 'Which sections are required?',
        documentIds,
      });
    await expect(ask(Array.from({ length: 21 }, () => id))).rejects.toMatchObject({ status: 400 });
    await expect(ask([id, id])).resolves.toMatchObject({ provider: 'demo' });
  });
});
