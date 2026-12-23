/** Small shared pieces of the interface. Their look is defined once, in styles.css. */
import { Component, useEffect, useId, useRef, useState, type ReactNode, type SelectHTMLAttributes } from "react";
import { Icon } from "./icons.tsx";

/** A native select, so that phones show their own picker, with the arrow of the site. */
export function Select({ className = "", children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={`select ${className}`}>
      <select className="field" {...rest}>{children}</select>
      <Icon name="chevron-down" size={16} />
    </span>
  );
}

/** True while the screen is at least as wide as a small laptop (the `lg` breakpoint). */
export function useWide() {
  const [wide, setWide] = useState(() => window.matchMedia("(min-width: 64rem)").matches);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 64rem)");
    const update = () => setWide(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return wide;
}

/**
 * A drawer on the right, or a full screen on phones. A real modal dialog: the browser keeps the
 * focus inside, closes it with Escape and gives the focus back to what opened it.
 */
export function Sheet({ open, onClose, title, full = false, footer, children }: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  full?: boolean;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closedByPage = useRef(false);
  const titleId = useId(); // Two sheets can be open at once: the method over a sale.
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) {
      // The page closes it (the visitor already asked, or the screen became wide enough to show the content
      // in the page): the "close" event that follows must not be taken for a request to close.
      closedByPage.current = true;
      element.close();
    }
  }, [open]);
  return (
    <dialog ref={dialog} className={`sheet ${full ? "sheet-full" : ""}`} aria-labelledby={titleId}
      onClose={() => { if (closedByPage.current) closedByPage.current = false; else onClose(); }}
      onClick={(event) => { if (event.target === dialog.current) onClose(); }}>
      {open && <>
        <div className="sheet-head">
          <h2 id={titleId} className="text-md">{title}</h2>
          <button type="button" className="btn btn-quiet btn-icon" onClick={onClose} aria-label="Fermer"><Icon name="x" /></button>
        </div>
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-foot">{footer}</div>}
      </>}
    </dialog>
  );
}

/** Information beside what it is about. Only errors are tinted. */
export function Note({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <p className={`note ${className}`}><Icon name="info" size={16} /><span>{children}</span></p>;
}

export function ErrorNote({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div role="alert" className={`error ${className}`}><Icon name="triangle-alert" className="mt-0.5" /><div className="min-w-0">{children}</div></div>;
}

/** Keeps a failure of one part (the map, drawn by a library) from emptying the whole page. */
export class Boundary extends Component<{ fallback: (retry: () => void) => ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) { console.error(error); }
  render() { return this.state.failed ? this.props.fallback(() => this.setState({ failed: false })) : this.props.children; }
}
