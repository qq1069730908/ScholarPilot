import {
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  AlertCircle,
  ArrowUpRight,
  ChevronDown,
  LoaderCircle,
  X,
  type LucideIcon,
} from "lucide-react";

export function BrandMark({
  size = 34,
  hero = false,
}: {
  size?: number;
  hero?: boolean;
}) {
  const id = useId().replaceAll(":", "");
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={hero ? "brand-mark hero-mark" : "brand-mark"}
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id={id}
          x1="8"
          y1="4"
          x2="56"
          y2="62"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#3a3a3f" />
          <stop offset=".45" stopColor="#1d1d1f" />
          <stop offset="1" stopColor="#0d0d0f" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="18" fill={`url(#${id})`} />
      <rect
        x="2.75"
        y="2.75"
        width="58.5"
        height="58.5"
        rx="17.25"
        stroke="white"
        strokeOpacity=".18"
        strokeWidth="1.25"
      />
      <path
        d="m17 42 12-26 5.5 14.5L49 36 22.5 48.5 27.5 35"
        stroke="white"
        strokeWidth="2.8"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <circle cx="34.5" cy="30.5" r="2.6" fill="#0071e3" />
    </svg>
  );
}
export function Glass({
  className = "",
  children,
  onPointerMove,
  onPointerLeave,
  onPointerCancel,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  const frame = useRef(0);
  const pointer = useRef({ x: 0, y: 0 });
  const track = useRef<MediaQueryList | null>(null);
  useEffect(() => {
    if (!window.matchMedia) return;
    track.current = window.matchMedia(
      "(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)",
    );
    return () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, []);
  const clearHighlight = (element: HTMLDivElement) => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    delete element.dataset.glassLight;
  };
  return (
    <div
      {...props}
      className={`glass ${className}`}
      onPointerMove={(event) => {
        onPointerMove?.(event);
        if (event.pointerType === "touch" || !track.current?.matches) return;
        pointer.current = { x: event.clientX, y: event.clientY };
        if (frame.current) return;
        const element = event.currentTarget;
        frame.current = requestAnimationFrame(() => {
          frame.current = 0;
          if (!track.current?.matches) return;
          const rect = element.getBoundingClientRect();
          element.style.setProperty(
            "--pointer-x",
            `${pointer.current.x - rect.left}px`,
          );
          element.style.setProperty(
            "--pointer-y",
            `${pointer.current.y - rect.top}px`,
          );
          element.dataset.glassLight = "on";
        });
      }}
      onPointerLeave={(event) => {
        clearHighlight(event.currentTarget);
        onPointerLeave?.(event);
      }}
      onPointerCancel={(event) => {
        clearHighlight(event.currentTarget);
        onPointerCancel?.(event);
      }}
    >
      {children}
    </div>
  );
}
export function Button({
  children,
  className = "",
  variant = "secondary",
  busy,
  icon: Icon,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  busy?: boolean;
  icon?: LucideIcon;
}) {
  return (
    <button
      {...props}
      disabled={props.disabled || busy}
      className={`button button-${variant} ${className}`}
    >
      {busy ? <LoaderCircle size={16} className="spin" /> : Icon ? <Icon size={17} /> : null}
      {children}
    </button>
  );
}
export function IconButton({
  icon: Icon,
  label,
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: LucideIcon;
  label: string;
}) {
  return (
    <button
      {...props}
      className={`icon-button ${className}`}
      title={label}
      aria-label={label}
    >
      <Icon size={19} strokeWidth={1.7} />
    </button>
  );
}
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  wide = false,
  className = "",
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  title: string;
  description?: string;
  children: ReactNode;
  wide?: boolean;
  className?: string;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="modal-overlay" />
        <DialogPrimitive.Content
          className={`modal glass ${wide ? "modal-wide" : ""} ${className}`}
          onOpenAutoFocus={(event) => {
            const element = (
              event.target as HTMLElement
            ).querySelector<HTMLElement>(
              "input:not([disabled]), textarea:not([disabled]), select:not([disabled])",
            );
            if (element) {
              event.preventDefault();
              element.focus();
            }
          }}
        >
          <div className="modal-heading">
            <DialogPrimitive.Title>{title}</DialogPrimitive.Title>
            <DialogPrimitive.Close asChild>
              <IconButton icon={X} label="关闭" />
            </DialogPrimitive.Close>
          </div>
          <DialogPrimitive.Description
            className={description ? "muted modal-description" : "sr-only"}
          >
            {description || title}
          </DialogPrimitive.Description>
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
export interface MenuItem {
  label: string;
  icon?: LucideIcon;
  onSelect(): void;
  danger?: boolean;
  disabled?: boolean;
}
export function Dropdown({
  trigger,
  items,
  label,
}: {
  trigger: ReactNode;
  items: MenuItem[];
  label?: string;
}) {
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        {typeof trigger === "string" ? (
          <button className="text-menu">
            {trigger}
            <ChevronDown size={14} />
          </button>
        ) : (
          trigger
        )}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="dropdown glass"
          sideOffset={8}
          align="start"
          aria-label={label}
        >
          {items.map((item, i) => (
            <Menu.Item
              key={`${item.label}-${i}`}
              className={`menu-item ${item.danger ? "danger" : ""}`}
              disabled={item.disabled}
              onSelect={item.onSelect}
            >
              {item.icon && <item.icon size={17} />}
              <span>{item.label}</span>
            </Menu.Item>
          ))}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
export function Empty({
  icon: Icon,
  title,
  children,
  action,
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <div className="empty-symbol">
        <Icon size={30} strokeWidth={1.3} />
      </div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}
export function ErrorState({
  error,
  retry,
}: {
  error: unknown;
  retry?(): void;
}) {
  return (
    <div className="error-state" role="alert">
      <AlertCircle size={20} />
      <div>
        {error instanceof Error
          ? error.message
          : String(error || "暂时无法读取，请重试。")}
        {retry && (
          <button className="text-link" onClick={retry}>
            重新加载
          </button>
        )}
      </div>
    </div>
  );
}
export const Loading = ({ label = "正在加载" }: { label?: string }) => (
  <div className="loading-state" role="status">
    <LoaderCircle className="spin" size={20} />
    <span>{label}</span>
  </div>
);
export function PageHeading({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="page-heading">
      <div>
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}
export const Badge = ({
  children,
  tone = "",
}: {
  children: ReactNode;
  tone?: string;
}) => <span className={`badge ${tone}`}>{children}</span>;
export function ExternalLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return /^https?:\/\//i.test(href) ? (
    <a href={href} target="_blank" rel="noreferrer" className="text-link">
      {children}
      <ArrowUpRight size={14} />
    </a>
  ) : null;
}
export function FormField({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="form-field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
