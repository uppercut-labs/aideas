import { Plus, Trash2 } from "lucide-react";
import { useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LIMITS, type Link } from "@/lib/api";

export interface LinkRow extends Link {
  /** Stable while editing, so React keeps each row's inputs and focus. */
  key: string;
}

interface LinksEditorProps {
  rows: LinkRow[];
  onChange: (rows: LinkRow[]) => void;
  /** Field errors from the API, keyed like "links[0].url". */
  errors: Record<string, string>;
}

export function newLinkRow(link: Link = { label: "", url: "" }): LinkRow {
  return { ...link, key: crypto.randomUUID() };
}

/** Labelled links ("Live", "Repo", "Shop"…): add, edit and remove rows; up to 20. */
export function LinksEditor({ rows, onChange, errors }: LinksEditorProps) {
  const baseId = useId();
  const listRef = useRef<HTMLUListElement>(null);

  function set(index: number, change: Partial<Link>) {
    onChange(rows.map((row, at) => (at === index ? { ...row, ...change } : row)));
  }

  function add() {
    onChange([...rows, newLinkRow()]);
    // Focus the new row's label once it renders.
    window.requestAnimationFrame(() => {
      const inputs = listRef.current?.querySelectorAll<HTMLInputElement>("input[data-link-label]");
      inputs?.[inputs.length - 1]?.focus();
    });
  }

  function remove(index: number) {
    onChange(rows.filter((_, at) => at !== index));
  }

  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium">Links</legend>
      {rows.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No links yet. Add one for a site, a repository, a shop or a document.
        </p>
      )}
      <ul ref={listRef} className="space-y-3">
        {rows.map((row, index) => {
          const labelId = `${baseId}-label-${row.key}`;
          const urlId = `${baseId}-url-${row.key}`;
          const labelError = errors[`links[${index}].label`];
          const urlError = errors[`links[${index}].url`] ?? errors[`links[${index}]`];
          const name = row.label.trim() === "" ? `link ${index + 1}` : row.label.trim();
          return (
            <li key={row.key} className="grid gap-2 sm:grid-cols-[10rem_1fr_auto] sm:items-start">
              <div>
                <label htmlFor={labelId} className="sr-only">
                  Label of link {index + 1}
                </label>
                <Input
                  id={labelId}
                  data-link-label
                  placeholder="Live"
                  maxLength={LIMITS.linkLabel}
                  value={row.label}
                  onChange={(event) => set(index, { label: event.target.value })}
                  aria-invalid={labelError !== undefined}
                  aria-describedby={labelError !== undefined ? `${labelId}-error` : undefined}
                />
                {labelError !== undefined && (
                  <p id={`${labelId}-error`} className="mt-1 text-sm text-destructive">
                    {labelError}
                  </p>
                )}
              </div>
              <div>
                <label htmlFor={urlId} className="sr-only">
                  URL of link {index + 1}
                </label>
                <Input
                  id={urlId}
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="https://example.com"
                  value={row.url}
                  onChange={(event) => set(index, { url: event.target.value })}
                  aria-invalid={urlError !== undefined}
                  aria-describedby={urlError !== undefined ? `${urlId}-error` : undefined}
                />
                {urlError !== undefined && (
                  <p id={`${urlId}-error`} className="mt-1 text-sm text-destructive">
                    {urlError}
                  </p>
                )}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => remove(index)}
                aria-label={`Remove ${name}`}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </li>
          );
        })}
      </ul>
      {rows.length < LIMITS.links && (
        <Button type="button" variant="outline" onClick={add}>
          <Plus aria-hidden="true" />
          Add link
        </Button>
      )}
    </fieldset>
  );
}
