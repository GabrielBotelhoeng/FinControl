import { Fragment } from 'react';
import { cn } from '../../lib/cn';

export const MARQUEE_ITEMS = [
  'Contas e cartões',
  'Faturas',
  'Orçamento',
  'Metas',
  'Calendário',
  'Importar extrato',
  'Relatórios em PDF e Excel',
  'Assistente de IA',
  'Funciona no celular',
];

/**
 * Os termos da faixa de trás (sub-projeto 20, V5): diferentes dos da frente. Curtos (sub-projeto 21): com a letra do
 * tamanho da da frente, termos longos deixavam só um inteiro à vista numa tela de 360 px.
 */
export const MARQUEE_BACK_ITEMS = ['Sem planilha', 'Comece grátis', 'Dados no Brasil', 'Contas em dia', 'App no celular', 'Tudo em reais'];

/**
 * Quantas vezes os rótulos se repetem dentro de cada lista: cada lista precisa ser pelo menos tão larga quanto a faixa
 * (112% da seção), senão o fim de cada volta deixa o lado direito vazio. Com 2, a de trás tem ~3.600 px no computador e a
 * da frente ~5.800 px, acima dos ~2.870 px de uma tela de 2560 px (CodeRabbit, PR #42).
 */
const REPEAT = 2;

/**
 * O modelo da faixa, igual nas duas (sub-projeto 21, F1): o limão com o texto escuro, a mesma fonte, peso e tamanho, e
 * as mesmas bolinhas. Exportados para o teste travar que nenhuma das duas ganhe um estilo próprio.
 */
export const MARQUEE_STRIP_CLASS = 'site-marquee -ml-[6%] flex w-[112%] overflow-hidden bg-brand py-4 text-brand-fg md:py-5';
export const MARQUEE_LABEL_CLASS = 'whitespace-nowrap px-4 font-display text-lg font-semibold tracking-[-0.01em] md:px-7 md:text-3xl';
export const MARQUEE_DOT_CLASS = 'h-2.5 w-2.5 shrink-0 rounded-full bg-brand-fg md:h-3 md:w-3';

/**
 * Uma lista da faixa. Só a primeira volta dos rótulos é lida (na lista que não é a cópia do laço); o resto é desenho.
 * `back` só troca o sentido.
 */
function Track({ items, hidden, back }: { items: string[]; hidden?: boolean; back?: boolean }) {
  return (
    <ul aria-hidden={hidden || undefined} className={cn('site-marquee-track flex shrink-0 items-center', back && 'site-marquee-track-back')}>
      {Array.from({ length: REPEAT }, (_, round) => items.map((label) => ({ label, round }))).flat().map(({ label, round }) => (
        <Fragment key={`${round}-${label}`}>
          <li aria-hidden={(!hidden && round > 0) || undefined} className={MARQUEE_LABEL_CLASS}>
            {label}
          </li>
          <li aria-hidden className={MARQUEE_DOT_CLASS} />
        </Fragment>
      ))}
    </ul>
  );
}

/**
 * Duas faixas rolantes em X (S12, sub-projeto 20, V5, e 21, F1–F3): as duas no mesmo modelo limão, com inclinações
 * opostas, a da frente indo para a esquerda e a de trás para a direita. A sombra leve fica num invólucro
 * (`site-marquee-shadow`, um `drop-shadow` que segue o degradê das pontas; um `box-shadow` na própria faixa seria cortado
 * pela máscara): onde as duas se cruzam, a da frente projeta a sombra sobre a de trás, e é só isso que as separa. Em cada
 * uma, a primeira lista é lida uma vez pelo leitor de tela e a cópia que fecha o laço fica `aria-hidden`. A animação é
 * CSS (compositor), as duas param com o mouse em cima da seção e somem com `prefers-reduced-motion`. A seção corta o que
 * passa da largura (sem rolagem horizontal a 360 px). No celular, as duas se encontram na ponta esquerda e se afastam
 * para a direita: um X cruzado no meio esconderia o texto da de trás numa tela de 360 px. No computador, cruzam no meio
 * a 5° e −4° (com 3° e −2° elas nunca se separavam: as duas, iguais, pareciam uma faixa borrada).
 */
export function Marquee() {
  return (
    <section aria-label="O que o FinControl faz" className="site-marquees relative isolate overflow-hidden pb-28 pt-14 md:py-24">
      <div className="site-marquee-shadow absolute inset-x-0 top-[168px] -translate-y-1/2 rotate-[9deg] md:top-1/2 md:rotate-[5deg]">
        <div className={MARQUEE_STRIP_CLASS}>
          <Track items={MARQUEE_BACK_ITEMS} back />
          <Track items={MARQUEE_BACK_ITEMS} back hidden />
        </div>
      </div>
      <div className="site-marquee-shadow relative -rotate-3 md:-rotate-[4deg]">
        <div className={MARQUEE_STRIP_CLASS}>
          <Track items={MARQUEE_ITEMS} />
          <Track items={MARQUEE_ITEMS} hidden />
        </div>
      </div>
    </section>
  );
}
