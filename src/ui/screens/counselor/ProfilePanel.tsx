import { useState } from "react";
import { Plus, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  COUNSELOR_AREAS,
  type AreaFacts,
  factsFromProfile,
  missingAreas,
  toCounselorFacts,
} from "@/core/counselor/facts";
import { useProfile } from "@/store/profile";

/**
 * What the counselor learned, on the profile the student can see (plan 43).
 * Every phrase is editable and removable; the chat and the career ideas use
 * exactly this, so a wrong note never sticks. The missing areas are the same
 * ones that keep the career-ideas button locked.
 */
export function ProfilePanel() {
  const { t } = useTranslation("counselor");
  const profile = useProfile((s) => s.profile);
  const facts = factsFromProfile(profile?.counselorFacts);
  const missing = missingAreas(facts);

  const save = (next: AreaFacts) => {
    void useProfile.getState().update({ counselorFacts: toCounselorFacts(next) }).catch(() => undefined);
  };

  return (
    <section aria-labelledby="counselor-profile-title" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <h2 id="counselor-profile-title" className="text-[1.0625rem] leading-[1.35] font-semibold tracking-[-0.005em]">
          {t("profile.title")}
        </h2>
        <p className="text-sm leading-[1.55] text-chart-grey">{t("profile.hint")}</p>
      </div>

      <dl className="flex flex-col gap-4">
        {COUNSELOR_AREAS.map((area) => (
          <div key={area} className="flex flex-col gap-1.5">
            <dt className="text-xs text-chart-grey">{t(`profile.areas.${area}`)}</dt>
            <dd className="m-0 flex flex-wrap items-start gap-1.5">
              {facts[area].map((phrase, index) => (
                <FactChip
                  key={`${area}:${index}:${phrase}`}
                  phrase={phrase}
                  onSave={(value) => {
                    const items = facts[area].map((item, i) => (i === index ? value : item)).filter(Boolean);
                    save({ ...facts, [area]: items });
                  }}
                  onRemove={() => save({ ...facts, [area]: facts[area].filter((_, i) => i !== index) })}
                />
              ))}
              {facts[area].length === 0 && <span className="text-xs text-chart-grey">{t("profile.empty")}</span>}
              <AddChip onAdd={(value) => save({ ...facts, [area]: [...facts[area], value] })} label={t(`profile.areas.${area}`)} />
            </dd>
          </div>
        ))}
      </dl>

      <p className="text-xs leading-[1.5] text-chart-grey">
        {missing.length === 0
          ? t("profile.complete")
          : t("profile.open", {
              n: missing.length,
              areas: missing.map((area) => t(`profile.areas.${area}`)).join(", "),
            })}
      </p>
    </section>
  );
}

/** One phrase: click the text to edit it, the x to drop it. */
function FactChip({
  phrase,
  onSave,
  onRemove,
}: {
  phrase: string;
  onSave: (value: string) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation("counselor");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(phrase);

  if (editing) {
    return (
      <input
        // eslint-disable-next-line jsx-a11y/no-autofocus -- the chip the student just pressed
        autoFocus
        value={draft}
        aria-label={t("profile.edit")}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setEditing(false);
          if (draft.trim() !== phrase) onSave(draft.trim());
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            (e.target as HTMLInputElement).blur();
          }
          if (e.key === "Escape") {
            setDraft(phrase);
            setEditing(false);
          }
        }}
        className="min-h-7 w-48 rounded-pill border border-foreground bg-panel px-3 text-[0.8125rem] leading-tight text-foreground outline-none focus-visible:outline-2 focus-visible:outline-signal"
      />
    );
  }

  return (
    <span className="inline-flex min-h-7 max-w-full items-center gap-1 rounded-pill border border-hairline bg-panel px-2.5 py-0.5 text-[0.8125rem] leading-tight">
      <button
        type="button"
        onClick={() => {
          setDraft(phrase);
          setEditing(true);
        }}
        className="max-w-[15rem] truncate rounded-sm text-left outline-none hover:text-signal focus-visible:outline-2 focus-visible:outline-signal"
      >
        {phrase}
      </button>
      <button
        type="button"
        onClick={onRemove}
        aria-label={t("profile.remove", { label: phrase })}
        className="grid size-4 place-items-center rounded-full text-chart-grey outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-signal"
      >
        <X className="size-3" aria-hidden="true" />
      </button>
    </span>
  );
}

function AddChip({ onAdd, label }: { onAdd: (value: string) => void; label: string }) {
  const { t } = useTranslation("counselor");
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={t("profile.addFor", { area: label })}
        className="grid size-7 place-items-center rounded-pill border border-dashed border-hairline text-chart-grey outline-none hover:border-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-signal"
      >
        <Plus className="size-3.5" aria-hidden="true" />
      </button>
    );
  }

  return (
    <input
      // eslint-disable-next-line jsx-a11y/no-autofocus -- the button the student just pressed
      autoFocus
      value={draft}
      aria-label={t("profile.addFor", { area: label })}
      placeholder={t("profile.addPlaceholder")}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        setOpen(false);
        setDraft("");
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          const value = draft.trim();
          setDraft("");
          setOpen(false);
          if (value) onAdd(value);
        }
        if (e.key === "Escape") {
          setDraft("");
          setOpen(false);
        }
      }}
      className="min-h-7 w-44 rounded-pill border border-foreground bg-panel px-3 text-[0.8125rem] leading-tight text-foreground outline-none focus-visible:outline-2 focus-visible:outline-signal"
    />
  );
}
