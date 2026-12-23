/** The place search: one field, with suggestions that can be used with the keyboard. */
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Icon } from "./icons.tsx";

/** `key` names the place itself, not its rank in the list: two places can read the same. */
export type Suggestion = { key: string; label: string; detail?: string };

export function SearchBox({ value, onChange, onSubmit, suggestions, onChoose, waiting, onClear, large = false, autoFocus = false }: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  suggestions: Suggestion[];
  onChoose: (key: string) => void;
  waiting: boolean;
  onClear?: () => void; // Shown when a place is chosen.
  large?: boolean;
  autoFocus?: boolean;
}) {
  const id = useId();
  const box = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState(false);
  // Kept by the place, not by its position: the list changes when more places are read, and Enter
  // must not choose another place than the one highlighted.
  const [marked, setMarked] = useState<string | null>(null);
  const active = marked === null ? -1 : suggestions.findIndex((item) => item.key === marked);
  const setActive = (index: number) => setMarked(suggestions[index]?.key ?? null);
  const shown = open && suggestions.length > 0;

  useEffect(() => {
    if (!shown) return;
    const close = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [shown]);

  const choose = (key: string) => { setOpen(false); setActive(-1); onChoose(key); };
  function submit(event: FormEvent) {
    event.preventDefault();
    if (shown && active >= 0) choose(suggestions[active].key);
    else { setOpen(true); setActive(-1); onSubmit(); }
  }
  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") { if (shown) event.preventDefault(); setOpen(false); setActive(-1); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    if (!shown) { setOpen(true); return; }
    const step = event.key === "ArrowDown" ? 1 : -1;
    setActive((active + step + suggestions.length + (active < 0 && step < 0 ? 1 : 0)) % suggestions.length);
  }

  return (
    <form ref={box} role="search" className="relative flex min-w-0 flex-1 gap-2" onSubmit={submit}>
      <label className="sr-only" htmlFor={`${id}-field`}>Adresse, commune ou code postal</label>
      <span className="relative block min-w-0 flex-1">
        <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" />
        <input id={`${id}-field`} type="search" enterKeyHint="search" autoComplete="off" spellCheck={false} autoFocus={autoFocus}
          role="combobox" aria-expanded={shown} aria-controls={`${id}-list`} aria-autocomplete="list"
          aria-activedescendant={shown && active >= 0 ? `${id}-option-${active}` : undefined}
          className={`field pl-10 ${large ? "min-h-12 text-md" : ""}`}
          placeholder="Adresse, commune ou code postal"
          value={value}
          onChange={(event) => { onChange(event.target.value); setOpen(true); setActive(-1); }}
          onFocus={() => setOpen(true)}
          onKeyDown={keyDown} />
        {shown && (
          <ul id={`${id}-list`} role="listbox" aria-label="Lieux proposés" className="menu absolute left-0 right-0 top-full z-30 mt-1 max-h-80 overflow-y-auto py-1">
            {suggestions.map((item, index) => (
              <li key={item.key} id={`${id}-option-${index}`} role="option" aria-selected={index === active} className="option cursor-pointer"
                onPointerMove={() => setActive(index)} onClick={() => choose(item.key)}>
                <span className="min-w-0">{item.label}</span>
                {item.detail && <span className="num shrink-0 text-sm text-ink-3">{item.detail}</span>}
              </li>
            ))}
          </ul>
        )}
      </span>
      <button type="submit" className={`btn btn-primary ${large ? "min-h-12 px-5" : ""}`}>{waiting ? "Recherche…" : "Rechercher"}</button>
      {onClear && <button type="button" onClick={onClear} className="btn btn-quiet btn-icon" aria-label="Effacer le lieu et revenir à l’accueil"><Icon name="x" /></button>}
    </form>
  );
}
