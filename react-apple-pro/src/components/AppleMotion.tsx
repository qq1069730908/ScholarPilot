import {
  useRef,
  type MouseEvent,
  type ReactNode,
} from "react";
import { motion, useReducedMotion } from "motion/react";
import type { LucideIcon } from "lucide-react";

export const APPLE_EASE = [0.22, 1, 0.36, 1] as const;

export function SpotlightSurface({
  className = "",
  children,
  delay = 0,
}: {
  className?: string;
  children: ReactNode;
  delay?: number;
}) {
  const reduced = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);

  const onMove = (e: MouseEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--mx", `${e.clientX - rect.left}px`);
    el.style.setProperty("--my", `${e.clientY - rect.top}px`);
  };

  return (
    <motion.div
      ref={ref}
      className={`ap-spotlight ${className}`}
      onMouseMove={onMove}
      initial={reduced ? false : { opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.42, delay, ease: APPLE_EASE }}
    >
      {children}
    </motion.div>
  );
}

export function StudioBanner({
  eyebrow,
  title,
  image,
  icon: Icon,
  stats,
  actions,
  imagePosition = "right center",
}: {
  eyebrow: string;
  title: string;
  image: string;
  icon: LucideIcon;
  stats?: { label: string; value: string | number }[];
  actions?: ReactNode;
  imagePosition?: string;
}) {
  const reduced = useReducedMotion();
  return (
    <motion.section
      className="ap-studio-banner"
      initial={reduced ? false : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.48, ease: APPLE_EASE }}
    >
      <div
        className="ap-studio-banner-bg"
        style={{
          backgroundImage: `url("${image}")`,
          backgroundPosition: imagePosition,
        }}
        aria-hidden="true"
      />
      <div className="ap-studio-banner-scrim" aria-hidden="true" />
      <div className="ap-studio-banner-content">
        <div className="ap-studio-banner-left">
          <div className="ap-studio-eyebrow">
            <Icon size={14} strokeWidth={2} />
            <span>{eyebrow}</span>
          </div>
          <h2>{title}</h2>
          {stats && stats.length > 0 && (
            <div className="ap-studio-stats">
              {stats.map((stat) => (
                <div key={stat.label} className="ap-studio-stat">
                  <strong>{stat.value}</strong>
                  <span>{stat.label}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        {actions && <div className="ap-studio-banner-actions">{actions}</div>}
      </div>
    </motion.section>
  );
}

/** Crisp Apple Industrial Design micro-diagrams for 5 scientific figure targets */
export function FigureMicroPreview({ targetId }: { targetId: string }) {
  if (targetId === "overview") {
    return (
      <svg className="ap-micro-svg" viewBox="0 0 180 54" fill="none" aria-hidden="true">
        <rect x="2" y="6" width="48" height="42" rx="8" fill="#ffffff" stroke="rgba(0,0,0,0.09)" />
        <rect x="10" y="14" width="22" height="4" rx="2" fill="#1d1d1f" />
        <rect x="10" y="23" width="32" height="3" rx="1.5" fill="#d2d2d7" />
        <rect x="10" y="30" width="26" height="3" rx="1.5" fill="#d2d2d7" />
        <path d="M54 27h10" stroke="#0071e3" strokeWidth="1.6" strokeLinecap="round" />
        <rect x="66" y="6" width="48" height="42" rx="8" fill="#ffffff" stroke="#0071e3" strokeOpacity="0.45" />
        <rect x="74" y="14" width="26" height="4" rx="2" fill="#0071e3" />
        <rect x="74" y="23" width="32" height="3" rx="1.5" fill="#c7dcf6" />
        <rect x="74" y="30" width="24" height="3" rx="1.5" fill="#c7dcf6" />
        <path d="M118 27h10" stroke="#0071e3" strokeWidth="1.6" strokeLinecap="round" />
        <rect x="130" y="6" width="48" height="42" rx="8" fill="#ffffff" stroke="rgba(0,0,0,0.09)" />
        <rect x="138" y="14" width="20" height="4" rx="2" fill="#1d1d1f" />
        <rect x="138" y="23" width="32" height="3" rx="1.5" fill="#d2d2d7" />
        <rect x="138" y="30" width="28" height="3" rx="1.5" fill="#d2d2d7" />
      </svg>
    );
  }
  if (targetId === "architecture") {
    return (
      <svg className="ap-micro-svg" viewBox="0 0 180 54" fill="none" aria-hidden="true">
        <rect x="8" y="16" width="34" height="22" rx="6" fill="#ffffff" stroke="rgba(0,0,0,0.1)" />
        <rect x="14" y="25" width="22" height="4" rx="2" fill="#86868b" />
        <rect x="62" y="4" width="56" height="19" rx="6" fill="#ffffff" stroke="#0071e3" strokeOpacity="0.55" />
        <rect x="72" y="11.5" width="36" height="4" rx="2" fill="#0071e3" />
        <rect x="62" y="31" width="56" height="19" rx="6" fill="#ffffff" stroke="rgba(0,0,0,0.1)" />
        <rect x="72" y="38.5" width="32" height="4" rx="2" fill="#1d1d1f" />
        <rect x="138" y="16" width="34" height="22" rx="6" fill="#1d1d1f" />
        <rect x="145" y="25" width="20" height="4" rx="2" fill="#ffffff" />
        <path d="M42 27h10l10-13M42 27h10l10 14M118 14l10 13h10M118 41l10-14h10" stroke="#86868b" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (targetId === "pipeline") {
    return (
      <svg className="ap-micro-svg" viewBox="0 0 180 54" fill="none" aria-hidden="true">
        <circle cx="20" cy="27" r="12" fill="#ffffff" stroke="rgba(0,0,0,0.12)" />
        <circle cx="20" cy="27" r="4" fill="#1d1d1f" />
        <path d="M32 27h18" stroke="#0071e3" strokeWidth="1.8" strokeDasharray="3 3" />
        <rect x="52" y="15" width="34" height="24" rx="8" fill="#ffffff" stroke="#0071e3" strokeOpacity="0.5" />
        <rect x="60" y="25" width="18" height="4" rx="2" fill="#0071e3" />
        <path d="M86 27h16" stroke="#0071e3" strokeWidth="1.8" />
        <rect x="104" y="15" width="34" height="24" rx="8" fill="#ffffff" stroke="rgba(0,0,0,0.12)" />
        <rect x="112" y="25" width="18" height="4" rx="2" fill="#1d1d1f" />
        <path d="M138 27h12" stroke="#86868b" strokeWidth="1.6" />
        <circle cx="162" cy="27" r="10" fill="#1d1d1f" />
        <path d="M158.5 27l2.5 2.5 4.5-5" stroke="#ffffff" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (targetId === "results") {
    return (
      <svg className="ap-micro-svg" viewBox="0 0 180 54" fill="none" aria-hidden="true">
        <line x1="10" y1="46" x2="86" y2="46" stroke="rgba(0,0,0,0.16)" strokeWidth="1.2" />
        <rect x="18" y="26" width="12" height="20" rx="3" fill="#d2d2d7" />
        <rect x="36" y="18" width="12" height="28" rx="3" fill="#86868b" />
        <rect x="54" y="8" width="12" height="38" rx="3" fill="#0071e3" />
        <rect x="72" y="14" width="12" height="32" rx="3" fill="#1d1d1f" />
        <line x1="102" y1="46" x2="172" y2="46" stroke="rgba(0,0,0,0.16)" strokeWidth="1.2" />
        <path d="M106 38 C122 34, 134 20, 148 16 C158 13, 165 10, 170 9" stroke="#0071e3" strokeWidth="2" strokeLinecap="round" />
        <circle cx="148" cy="16" r="3.5" fill="#ffffff" stroke="#0071e3" strokeWidth="1.8" />
        <circle cx="170" cy="9" r="3.5" fill="#0071e3" />
      </svg>
    );
  }
  return (
    <svg className="ap-micro-svg" viewBox="0 0 180 54" fill="none" aria-hidden="true">
      <rect x="12" y="8" width="66" height="38" rx="9" fill="#ffffff" stroke="rgba(0,0,0,0.1)" strokeDasharray="4 3" />
      <rect x="24" y="18" width="42" height="5" rx="2.5" fill="#1d1d1f" />
      <rect x="24" y="28" width="28" height="4" rx="2" fill="#d2d2d7" />
      <rect x="94" y="8" width="74" height="17" rx="6" fill="#ffffff" stroke="#0071e3" strokeOpacity="0.45" />
      <rect x="104" y="14.5" width="38" height="4" rx="2" fill="#0071e3" />
      <rect x="94" y="30" width="74" height="16" rx="6" fill="#ffffff" stroke="rgba(0,0,0,0.1)" />
      <rect x="104" y="36" width="46" height="4" rx="2" fill="#86868b" />
    </svg>
  );
}
