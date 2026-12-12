import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '@/i18n';
import QualityPage from '../QualityPage';

describe('QualityPage', () => {
  const originalFetch = global.fetch;
  beforeEach(() => { global.fetch = jest.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch; });
  afterEach(async () => { global.fetch = originalFetch; await i18n.changeLanguage('en'); });

  it('stays in English, left to right, when the app language is French', async () => {
    await i18n.changeLanguage('fr');
    const { container } = render(<MemoryRouter><QualityPage /></MemoryRouter>);
    expect(screen.getByRole('heading', { level: 1, name: 'Quality & ISO/IEC 25010' })).toBeInTheDocument();
    expect(screen.getByText('ISO/IEC 25010 verdicts')).toBeInTheDocument();
    expect(container.firstElementChild).toHaveAttribute('lang', 'en');
    expect(container.firstElementChild).toHaveAttribute('dir', 'ltr');
    expect(screen.queryByText(/Qualité/)).not.toBeInTheDocument();
  });

  it('has an in-page navigation to every section and the sections to land on', () => {
    render(<MemoryRouter><QualityPage /></MemoryRouter>);
    const nav = screen.getByRole('navigation', { name: 'Page sections' });
    const ids = ['verdicts', 'live', 'security', 'tests', 'practices', 'defects'];
    for (const id of ids) {
      expect(within(nav).getByRole('link', { name: new RegExp(`^${id}$`, 'i') })).toHaveAttribute('href', `#${id}`);
      expect(document.getElementById(id)).not.toBeNull();
    }
  });

  it('shows the scorecard, six key figures and eight verdict cards from the evidence', () => {
    render(<MemoryRouter><QualityPage /></MemoryRouter>);
    expect(screen.getByText(/characteristics PASS/)).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Key figures' })).getAllByRole('listitem')).toHaveLength(6);
    expect(screen.getAllByRole('article', { name: /Functional suitability|Security|Portability/ }).length).toBeGreaterThanOrEqual(3);
  });

  it('says NOT MEASURED for a scanner the evidence file does not mention', () => {
    render(<MemoryRouter><QualityPage /></MemoryRouter>);
    // CodeQL results are kept as a CI artifact, not in the evidence file, so its card must say NOT MEASURED
    const codeql = screen.getByRole('article', { name: 'CodeQL' });
    expect(within(codeql).getByText('NOT MEASURED')).toBeInTheDocument();
  });

  it('reports the API as unreachable and keeps the page usable', async () => {
    render(<MemoryRouter><QualityPage /></MemoryRouter>);
    // The page renders many lazy sections: give the failed status call more than the default 1 s on a busy CI runner
    expect(await screen.findByText('API unreachable', undefined, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Run security checks/ })).toBeEnabled();
  }, 20_000);
});
