import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Suspense, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { preloadable, retrying, usePreloaded } from './preloadable';

const Page = ({ label }: { label: string }) => <p>{label}</p>;

describe('preloadable (sub-projeto 18: hidratar sem jogar fora o HTML estático)', () => {
  it('sem pré-carga, funciona como o lazy: mostra o fallback e depois a página', async () => {
    const Lazy = preloadable(() => Promise.resolve({ default: Page }));
    render(
      <Suspense fallback={<p>carregando</p>}>
        <Lazy label="pagina" />
      </Suspense>,
    );
    expect(screen.getByText('carregando')).toBeInTheDocument();
    expect(await screen.findByText('pagina')).toBeInTheDocument();
  });

  it('pré-carregada, desenha na hora, sem suspender (o React não deixa a parte desidratada)', async () => {
    const Lazy = preloadable(() => Promise.resolve({ default: Page }));
    await Lazy.preload();
    render(
      <Suspense fallback={<p>carregando</p>}>
        <Lazy label="pagina" />
      </Suspense>,
    );
    expect(screen.queryByText('carregando')).toBeNull();
    expect(screen.getByText('pagina')).toBeInTheDocument();
  });

  it('a pré-carga busca o módulo uma vez só', async () => {
    let calls = 0;
    const Lazy = preloadable(() => {
      calls += 1;
      return Promise.resolve({ default: Page });
    });
    await Promise.all([Lazy.preload(), Lazy.preload()]);
    render(<Lazy label="x" />);
    expect(calls).toBe(1);
  });

  it('se a carga falhar, a próxima tenta de novo (não reaproveita a promessa rejeitada), e o lazy também', async () => {
    let calls = 0;
    const Lazy = preloadable(() => {
      calls += 1;
      return calls === 1 ? Promise.reject<{ default: typeof Page }>(new Error('rede')) : Promise.resolve({ default: Page });
    });
    await expect(Lazy.preload()).rejects.toThrow('rede');
    await Lazy.preload();
    expect(calls).toBe(2);
    render(<Lazy label="de novo" />);
    expect(screen.getByText('de novo')).toBeInTheDocument();
  });
});

describe('usePreloaded (esperar o pedaço sem Suspense, sub-projeto 28)', () => {
  function Gate({ page: Lazy, wanted = true }: { page: ReturnType<typeof preloadable<{ label: string }>>; wanted?: boolean }) {
    if (!usePreloaded(Lazy, wanted)) return <p>esperando</p>;
    return (
      <Suspense fallback={<p>suspendeu</p>}>
        <Lazy label="pagina" />
      </Suspense>
    );
  }

  it('espera o pedaço e desenha a página sem passar pelo fallback do Suspense', async () => {
    let arrive: (m: { default: typeof Page }) => void = () => {};
    const Lazy = preloadable(() => new Promise<{ default: typeof Page }>((resolve) => (arrive = resolve)));
    render(<Gate page={Lazy} />);
    expect(screen.getByText('esperando')).toBeInTheDocument();
    await act(async () => arrive({ default: Page }));
    expect(screen.getByText('pagina')).toBeInTheDocument();
  });

  it('sem precisar da página, não carrega nada', () => {
    const factory = vi.fn(() => Promise.resolve({ default: Page }));
    render(<Gate page={preloadable(factory)} wanted={false} />);
    expect(factory).not.toHaveBeenCalled();
  });

  it('se a carga falhar, deixa o lazy tentar de novo (e cair no erro da rota), sem esperar para sempre', async () => {
    let calls = 0;
    const Lazy = preloadable(() => (++calls === 1 ? Promise.reject<{ default: typeof Page }>(new Error('rede')) : Promise.resolve({ default: Page })));
    render(<Gate page={Lazy} />);
    expect(await screen.findByText('pagina')).toBeInTheDocument();
    expect(calls).toBe(2);
  });
});

it('a página desenhada pelo lazy não é remontada (nem perde o estado) quando é redesenhada depois da carga', async () => {
  const Counter = ({ label }: { label: string }) => {
    const [n, setN] = useState(0);
    return <button onClick={() => setN(n + 1)}>{`${label} ${n}`}</button>;
  };
  const Lazy = preloadable(() => Promise.resolve({ default: Counter }));
  const ui = (label: string) => (
    <Suspense fallback={<p>carregando</p>}>
      <Lazy label={label} />
    </Suspense>
  );
  const { rerender } = render(ui('a'));
  await userEvent.click(await screen.findByRole('button', { name: 'a 0' }));
  rerender(ui('b'));
  expect(screen.getByRole('button', { name: 'b 1' })).toBeInTheDocument();
});

describe('retrying (carga do pedaço da página antes de hidratar)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('tenta de novo depois de cada espera e resolve quando uma tentativa dá certo', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const load = () => (++calls < 3 ? Promise.reject(new Error('rede')) : Promise.resolve('ok'));
    const result = retrying(load, [1000, 3000]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(3000);
    await expect(result).resolves.toBe('ok');
    expect(calls).toBe(3);
  });

  it('rejeita depois da última tentativa', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const result = retrying(() => (calls++, Promise.reject(new Error('rede'))), [500]);
    const settled = expect(result).rejects.toThrow('rede');
    await vi.advanceTimersByTimeAsync(500);
    await settled;
    expect(calls).toBe(2);
  });
});
