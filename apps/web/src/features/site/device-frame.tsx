import { cn } from '../../lib/cn';
import type { Capture } from './captures';

/** A captura dentro da moldura, ou um placeholder com a mesma proporção enquanto ela não existe. */
function Screen({ capture, priority, sizes, className }: { capture: Capture; priority?: boolean; sizes?: string; className?: string }) {
  if (!capture.src) {
    return (
      <div
        role="img"
        aria-label={capture.alt}
        className={cn('w-full bg-[linear-gradient(160deg,var(--surface-2),var(--primary-soft))]', className)}
        style={{ aspectRatio: `${capture.width} / ${capture.height}` }}
      />
    );
  }
  return (
    <img
      src={capture.src}
      srcSet={capture.srcSet}
      sizes={capture.srcSet ? sizes : undefined}
      alt={capture.alt}
      width={capture.width}
      height={capture.height}
      decoding="async"
      loading={priority ? 'eager' : 'lazy'}
      fetchPriority={priority ? 'high' : 'auto'}
      className={cn('block h-auto w-full', className)}
    />
  );
}

/** Um botão lateral em metal: sai um pouco do corpo (a parte de dentro fica sob ele) e não é lido nem tocado. */
function SideButton({ className }: { className: string }) {
  return <span aria-hidden data-device-button className={cn('device-metal pointer-events-none absolute', className)} />;
}

/**
 * Celular em CSS com cara de iPhone 17 Pro Max (sub-projeto 21, M1–M3; medidas na spec). Tudo é fração da largura da
 * própria moldura (`@container` + `cqw`), então ela fica igual de ~105 a ~330 px: metal de 0,8 cqw com um brilho
 * diagonal, vidro preto de 2,2 cqw (borda total de 3 cqw, a do aparelho), cantos concêntricos (corpo 16,5, vidro 15,7,
 * tela 13,5; sub-projeto 22: a tela tem os 62 pt de 440 pt do aparelho, ~14% da largura dela), a Dynamic Island em
 * cápsula (28,6% da tela, 126:37) e os botões: Ação e volume à esquerda, lateral e Controle da Câmera à direita. A faixa
 * de status (5% da largura) guarda a ilha sem cobrir o logo da captura. Nada de 3D (DESIGN.md).
 * `sizes` é a largura da tela na página, para o navegador escolher entre a captura de 560 e a de 780 px.
 */
export function PhoneFrame({
  capture,
  priority,
  sizes = '320px',
  className,
}: {
  capture: Capture;
  priority?: boolean;
  sizes?: string;
  className?: string;
}) {
  return (
    <div data-device="phone" className={cn('@container relative', className)}>
      <SideButton className="-left-[0.6cqw] top-[18%] h-[3.6%] w-[1cqw] rounded-l-[0.5cqw]" />
      <SideButton className="-left-[0.6cqw] top-[26%] h-[6%] w-[1cqw] rounded-l-[0.5cqw]" />
      <SideButton className="-left-[0.6cqw] top-[34.5%] h-[6%] w-[1cqw] rounded-l-[0.5cqw]" />
      <SideButton className="-right-[0.6cqw] top-[27%] h-[10%] w-[1cqw] rounded-r-[0.5cqw]" />
      <SideButton className="-right-[0.35cqw] top-[58%] h-[7%] w-[0.8cqw] rounded-r-[0.4cqw]" />
      <div className="device-metal device-body relative rounded-[16.5cqw] p-[0.8cqw]">
        <div className="rounded-[15.7cqw] bg-[#0B0C0A] p-[2.2cqw]">
          <div className="relative overflow-hidden rounded-[13.5cqw] bg-background pt-[5%]">
            <Screen capture={capture} priority={priority} sizes={sizes} />
            {/* A margem em % vem da largura da tela: 11 pt de 440 pt do topo. */}
            <span
              aria-hidden
              data-island
              className="absolute left-1/2 top-0 mt-[2.5%] aspect-[126/37] w-[28.6%] -translate-x-1/2 rounded-full bg-black"
            >
              <span className="absolute right-[13%] top-1/2 aspect-square h-[46%] -translate-y-1/2 rounded-full bg-[radial-gradient(circle_at_35%_35%,#34405c,#090a0c_62%)]" />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Notebook em CSS, com cara de MacBook (sub-projeto 20, V7): a tampa quase-preta com a câmera e uma sombra marcada; a
 * base em alumínio, mais larga, com a reentrância da abertura no meio da frente; e a sombra no chão. A borda da base
 * (`#7F8576`) fica acima de 3:1 contra o fundo claro da seção, para ela não sumir.
 */
export function LaptopFrame({ capture, className }: { capture: Capture; className?: string }) {
  return (
    <div className={cn('relative', className)}>
      <div className="relative rounded-t-[18px] border border-[#2A2F22] bg-[#14170F] p-[10px] pb-[14px] shadow-[0_36px_60px_-26px_rgba(20,23,15,0.6)]">
        <span aria-hidden className="absolute left-1/2 top-[3px] h-1 w-1 -translate-x-1/2 rounded-full bg-[#3A4030]" />
        <div className="overflow-hidden rounded-[8px] bg-surface">
          <Screen capture={capture} />
        </div>
      </div>
      <div aria-hidden className="relative -mx-[7%]">
        {/* Sombra no chão: gradiente radial, sem `filter: blur`. */}
        <span className="absolute inset-x-[3%] -bottom-5 h-8 bg-[radial-gradient(closest-side,rgb(20_23_15/0.32),transparent)]" />
        <div className="relative h-3.5 rounded-b-[18px] border border-t-0 border-[#7F8576] bg-[linear-gradient(#E1E4DA,#D9DCD3_30%,#B9BDB2_75%,#A3A89A)] shadow-[inset_0_1px_0_rgb(255_255_255/0.75)] md:h-5">
          <span className="absolute left-1/2 top-0 h-[45%] w-[15%] -translate-x-1/2 rounded-b-lg bg-[linear-gradient(#9EA396,#B9BDB2)]" />
        </div>
      </div>
    </div>
  );
}

/**
 * iPad em CSS com cara de iPad Pro 11" (sub-projeto 21, M4; medidas na spec): bordas finas e iguais nos quatro lados
 * (metal de 0,7 cqw + vidro preto de 4,1 cqw, os 8,5 mm do aparelho), cantos concêntricos (corpo 9, vidro 8,3, tela
 * 4,2; sub-projeto 22, mais redondos como nas fotos da frente do aparelho), a câmera no centro da borda de cima e os botões (o de cima e o volume à direita). Proporcional como o celular.
 */
export function TabletFrame({ capture, className }: { capture: Capture; className?: string }) {
  return (
    <div data-device="tablet" className={cn('@container relative', className)}>
      <SideButton className="-top-[0.5cqw] right-[14%] h-[0.9cqw] w-[10%] rounded-t-[0.45cqw]" />
      <SideButton className="-right-[0.5cqw] top-[7%] h-[5.5%] w-[0.9cqw] rounded-r-[0.45cqw]" />
      <SideButton className="-right-[0.5cqw] top-[13.5%] h-[5.5%] w-[0.9cqw] rounded-r-[0.45cqw]" />
      <div className="device-metal device-body relative rounded-[9cqw] p-[0.7cqw]">
        <div className="relative rounded-[8.3cqw] bg-[#0B0C0A] p-[4.1cqw]">
          <span
            aria-hidden
            data-camera
            className="absolute left-1/2 top-[2.05cqw] aspect-square w-[1.3cqw] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[radial-gradient(circle_at_35%_35%,#34405c,#090a0c_62%)]"
          />
          <div className="overflow-hidden rounded-[4.2cqw] bg-background">
            <Screen capture={capture} />
          </div>
        </div>
      </div>
    </div>
  );
}
