import * as Dialog from "@radix-ui/react-dialog";
import { motion, useReducedMotion } from "motion/react";
import { useId, useRef, type ReactNode } from "react";
import { Search, X } from "lucide-react";
import { IconButton } from "./ui";

/** The original catalog's compact segmented navigation. */
export function CatalogSegments<T extends string>({
  label,
  options,
  value,
  onChange,
  tabs = false,
  disabled = false,
  className = "",
  panelId,
}: {
  label: string;
  options: readonly { value: T; label: ReactNode; tooltip?: string }[];
  value: T;
  onChange: (value: T) => void;
  tabs?: boolean;
  disabled?: boolean;
  className?: string;
  panelId?: string;
}) {
  const indicator = useId();
  const reducedMotion = useReducedMotion();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div
      className={`catalog-segments ${className}`}
      role={tabs ? "tablist" : "group"}
      aria-label={label}
    >
      {options.map((item, index) => {
        const selected = item.value === value;
        return (
          <button
            key={item.value}
            ref={(button) => {
              buttons.current[index] = button;
            }}
            type="button"
            disabled={disabled}
            role={tabs ? "tab" : undefined}
            id={panelId ? `${panelId}-${item.value}` : undefined}
            aria-controls={panelId}
            aria-label={item.tooltip}
            aria-selected={tabs ? selected : undefined}
            aria-pressed={tabs ? undefined : selected}
            tabIndex={tabs ? (selected ? 0 : -1) : undefined}
            onClick={() => onChange(item.value)}
            onKeyDown={(event) => {
              if (!tabs) return;
              const moves: Record<string, number> = {
                ArrowLeft: (index + options.length - 1) % options.length,
                ArrowRight: (index + 1) % options.length,
                Home: 0,
                End: options.length - 1,
              };
              const next = moves[event.key];
              if (next === undefined) return;
              event.preventDefault();
              onChange(options[next].value);
              buttons.current[next]?.focus();
            }}
          >
            {selected && (
              <motion.span
                className="catalog-segment-indicator"
                layoutId={reducedMotion ? undefined : indicator}
                transition={{ duration: 0.16 }}
                aria-hidden
              />
            )}
            <span className="catalog-segment-label">{item.label}</span>
            {item.tooltip && (
              <span className="catalog-segment-tooltip" aria-hidden="true">
                {item.tooltip}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function CatalogSearch({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="catalog-search">
      <Search size={16} aria-hidden />
      <input
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

export function CatalogDialog({
  open,
  onClose,
  title,
  description,
  icon,
  status,
  drawer = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  icon?: ReactNode;
  status?: ReactNode;
  drawer?: boolean;
  children: ReactNode;
}) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          className={
            drawer
              ? "catalog-overlay catalog-drawer-overlay"
              : "catalog-overlay"
          }
        />
        <Dialog.Content
          className={
            drawer ? "catalog-dialog catalog-drawer" : "catalog-dialog"
          }
        >
          <header className="catalog-dialog-heading">
            {icon}
            <Dialog.Title>{title}</Dialog.Title>
            {status}
            <Dialog.Close asChild>
              <IconButton label="关闭" icon={X} />
            </Dialog.Close>
          </header>
          <Dialog.Description className="sr-only">
            {description || title}
          </Dialog.Description>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
