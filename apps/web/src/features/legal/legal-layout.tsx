import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Logo } from '../../components/ui/logo';
import { Panel } from '../../components/ui/panel';
import { usePublicHead, type PublicPath } from '../../lib/public-head';

export const CONTACT = 'botelhog45@gmail.com';

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-display text-xl font-semibold tracking-tight">{title}</h2>
      <div className="flex flex-col gap-3 text-[0.95rem] leading-relaxed text-muted [&_strong]:font-semibold [&_strong]:text-text">{children}</div>
    </section>
  );
}

export function List({ children }: { children: ReactNode }) {
  return <ul className="flex list-disc flex-col gap-2 pl-5 marker:text-primary">{children}</ul>;
}

const linkClass = 'text-text underline underline-offset-2 hover:text-primary';

export function MailLink() {
  return (
    <a href={`mailto:${CONTACT}`} className={linkClass}>
      {CONTACT}
    </a>
  );
}

export function DocLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className={linkClass}>
      {children}
    </Link>
  );
}

/**
 * Moldura das páginas públicas de documentos (privacidade, termos): fora do login, legível em 360 px. Cada uma tem a
 * própria cabeça (título, descrição e canonical; sub-projeto 18, E6).
 */
export function LegalPage({ path, title, meta, intro, children }: { path: PublicPath; title: string; meta: string; intro: ReactNode; children: ReactNode }) {
  usePublicHead(path);
  return (
    <div className="aurora min-h-dvh overflow-clip">
      <main className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-10 md:px-8 md:py-16">
        <Link to="/entrar" className="inline-flex w-fit items-center gap-2 text-sm text-muted hover:text-text">
          <ArrowLeft aria-hidden className="h-4 w-4" />
          Voltar para o FinControl
        </Link>
        <header className="flex flex-col gap-3">
          <Logo />
          <h1 className="font-display text-[clamp(2rem,5vw,3rem)] font-extrabold leading-tight tracking-[-0.02em]">{title}</h1>
          <p className="text-sm text-muted">{meta}</p>
        </header>

        <Panel className="flex flex-col gap-8 p-6 md:p-10">
          <p className="text-[0.95rem] leading-relaxed text-muted">{intro}</p>
          {children}
        </Panel>
      </main>
    </div>
  );
}
