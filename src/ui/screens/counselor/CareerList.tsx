import { useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { Bookmark, Check, Globe, ThumbsDown, ThumbsUp } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { CAREER_DATA } from "@/core/careers";
import type { CareerFacts, CareerIdea } from "@/core/contracts";
import { Badge } from "@/ui/components/Chip";
import { Panel } from "@/ui/components/Panel";
import { ProgressLine } from "@/ui/components/ProgressLine";
import { Button } from "@/ui/components/ui/button";
import { useFinder } from "@/ui/screens/finder/useFinder";
import { CounselorErrorNote } from "./CounselorErrorNote";
import { useCounselor } from "./useCounselor";

const DIMENSIONS = ["passions", "strengths", "goals", "earning"] as const;
const STAGGER_MS = 24;
const STAGGER_CAP = 8;

const normalizeTitle = (title: string) => title.trim().toLowerCase();

/** Career ideas as a ranked column of panels, not a grid of equal cards. */
export function CareerList() {
  const { t } = useTranslation("counselor");
  const allCareers = useCounselor((s) => s.careers);
  const latestBatchIds = useCounselor((s) => s.latestBatchIds);
  const status = useCounselor((s) => s.status);
  const error = useCounselor((s) => s.error);

  // Only the newest batch is listed in full, highest fit first. Saved ideas from
  // earlier batches go to a compact sub-list.
  const latestSet = latestBatchIds ? new Set(latestBatchIds) : null;
  const careers = (latestSet ? allCareers.filter((c) => latestSet.has(c.id)) : allCareers)
    .slice()
    .sort((a, b) => b.overall - a.overall);
  const latestTitles = new Set(careers.map((c) => normalizeTitle(c.title)));
  const earlierSaved = latestSet
    ? dedupeByTitle(
        allCareers
          .filter((c) => c.saved && !latestSet.has(c.id))
          .sort((a, b) => Number(b.id) - Number(a.id)),
      ).filter((c) => !latestTitles.has(normalizeTitle(c.title)))
    : [];

  const [initialIds] = useState(() => new Set(careers.map((c) => c.id)));
  const firstNew = careers.findIndex((c) => !initialIds.has(c.id));

  const careerError = error && (error.scope === "careers" || error.scope === "save") ? error : null;
  if (careers.length === 0 && earlierSaved.length === 0 && status !== "thinking-careers" && !careerError) return null;

  return (
    <section className="flex flex-col gap-4">
      {careers.length > 0 && (
        <h2 className="text-2xl leading-[1.2] font-semibold tracking-[-0.015em]">{t("careers.heading")}</h2>
      )}
      {status === "thinking-careers" && (
        <ProgressLine message={careers.length === 0 ? t("careers.thinking") : t("careers.thinkingMore")} />
      )}
      {careerError && (
        <CounselorErrorNote
          error={careerError}
          title={careerError.scope === "save" ? "errors.saveTitle" : "errors.careersTitle"}
          canRetry={careerError.scope === "careers"}
        />
      )}
      <ol className="flex flex-col gap-4">
        {careers.map((career, index) => {
          const isNew = !initialIds.has(career.id);
          const delay = isNew ? Math.min(index - firstNew, STAGGER_CAP) * STAGGER_MS : 0;
          return (
            <li key={career.id}>
              <CareerCard
                career={career}
                style={isNew ? { animationDelay: `${delay}ms` } : undefined}
                animate={isNew}
              />
            </li>
          );
        })}
      </ol>
      {earlierSaved.length > 0 && <SavedCareers careers={earlierSaved} />}
    </section>
  );
}

/** Keeps the first career for each title (the list is already newest first). */
function dedupeByTitle(careers: CareerIdea[]): CareerIdea[] {
  const seen = new Set<string>();
  return careers.filter((c) => {
    const key = normalizeTitle(c.title);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Saved careers from earlier batches: a compact list of titles, each with its own save toggle. */
function SavedCareers({ careers }: { careers: CareerIdea[] }) {
  const { t } = useTranslation("counselor");
  const toggleSaved = useCounselor((s) => s.toggleSaved);
  return (
    <section className="flex flex-col gap-3 border-t border-hairline pt-6">
      <h3 className="text-[1.0625rem] leading-[1.35] font-semibold">{t("careers.savedHeading")}</h3>
      <ul className="flex flex-col">
        {careers.map((career) => (
          <li key={career.id} className="flex items-center justify-between gap-4 border-b border-hairline py-2.5">
            <span className="min-w-0 break-words text-sm">{career.title}</span>
            <Button variant="quiet" aria-pressed={true} onClick={() => void toggleSaved(career.id)}>
              <Bookmark className="fill-current" aria-hidden="true" />
              {t("careers.saved")}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The occupation-table facts on a career card: tasks, entry education, outlook
 * and the source credit the O*NET/ESCO licences require. Nothing here is model
 * output, and the block only appears when the title matched a row confidently.
 */
function CareerFactsBlock({ facts }: { facts: CareerFacts }) {
  const { t } = useTranslation("counselor");
  const source = facts.occupation.onet ? "onet" : "esco";
  const sources = [source === "onet" ? "O*NET" : "ESCO", ...(facts.outlook ? ["BLS"] : [])].join(" · ");
  return (
    <div className="flex flex-col gap-2.5 rounded-control border border-hairline px-4 py-3">
      {facts.tasks.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <p className="text-xs text-chart-grey">{t("careers.facts.tasks")}</p>
          <ul className="flex flex-col gap-1.5">
            {facts.tasks.slice(0, 3).map((task) => (
              <li key={task} className="max-w-[70ch] pl-1 text-sm leading-[1.5]">
                {task}
              </li>
            ))}
          </ul>
        </div>
      )}
      {facts.entryEducation && (
        <p className="max-w-[70ch] text-sm leading-[1.5]">
          <span className="mr-1.5 text-xs text-chart-grey">{t("careers.facts.entry")}</span>
          {facts.entryEducation}
        </p>
      )}
      {facts.outlook && (
        <p className="max-w-[70ch] text-sm leading-[1.5]">
          <span className="mr-1.5 text-xs text-chart-grey">{t("careers.facts.outlook")}</span>
          {facts.outlook}
        </p>
      )}
      <p className="text-xs leading-snug text-chart-grey">
        <button
          type="button"
          className="text-left underline decoration-hairline underline-offset-2 hover:text-foreground"
          title={CAREER_DATA.sources[source].attribution}
          onClick={() => {
            openUrl(facts.sourceUrl).catch((err: unknown) =>
              console.error("Could not open the career source", err),
            );
          }}
        >
          {t("careers.facts.source", { sources })}
        </button>
      </p>
    </div>
  );
}

function CareerCard({
  career,
  animate,
  style,
}: {
  career: CareerIdea;
  animate: boolean;
  style?: CSSProperties;
}) {
  const { t } = useTranslation("counselor");
  const navigate = useNavigate();
  const toggleSaved = useCounselor((s) => s.toggleSaved);
  const react = useCounselor((s) => s.react);
  const setCareerHandoff = useFinder((s) => s.setCareerHandoff);
  const [rejecting, setRejecting] = useState(false);
  const [why, setWhy] = useState("");
  const dimensions = DIMENSIONS.filter((d) => d in career.fitBreakdown);
  const reaction = career.reaction ?? null;

  const findUniversities = () => {
    setCareerHandoff({ title: career.title, fieldOfStudy: career.fieldOfStudy, degreeKeywords: career.degreeKeywords });
    navigate("/finder");
  };

  return (
    <Panel
      className={`flex flex-col gap-4 ${animate ? "motion-safe:animate-in motion-safe:fade-in" : ""}`}
      style={style}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-xl leading-[1.25] font-semibold tracking-[-0.01em]">{career.title}</h3>
            <Badge className="capitalize">{t(`careers.kind.${career.kind}`)}</Badge>
          </div>
          <p className="max-w-[62ch] text-sm leading-[1.55] text-chart-grey">{career.summary}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-0.5">
          <span className="font-mono text-2xl leading-none font-semibold tabular-nums">{career.overall}%</span>
          <span className="text-xs text-chart-grey">{t("careers.overall")}</span>
        </div>
      </div>

      <p className="max-w-[70ch] text-[0.9375rem] leading-[1.6]">
        <span className="mr-1.5 text-xs text-chart-grey">{t("careers.whyYou")}</span>
        {career.whyYou}
      </p>

      {career.facts && <CareerFactsBlock facts={career.facts} />}

      {career.nextSteps.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <p className="text-xs text-chart-grey">{t("careers.nextSteps")}</p>
          <ul className="flex flex-col gap-1.5 pl-1">
            {career.nextSteps.map((step) => (
              <li key={step} className="flex gap-2 text-sm leading-[1.5]">
                <Check className="mt-0.5 size-4 shrink-0 text-chart-grey" aria-hidden="true" />
                <span>{step}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {dimensions.length > 0 && (
        <dl className="grid gap-2 sm:grid-cols-2">
          {dimensions.map((dimension) => {
            const value = career.fitBreakdown[dimension] ?? 0;
            return (
              <div key={dimension} className="flex flex-col gap-1">
                <dt className="flex items-baseline justify-between gap-3 text-xs text-foreground">
                  <span>{t(`priorities.${dimension}`)}</span>
                  <span className="font-mono font-medium tabular-nums">{value}%</span>
                </dt>
                <dd className="m-0 h-1.5 w-full overflow-hidden rounded-pill bg-shoal">
                  <div className="h-full rounded-pill bg-foreground" style={{ width: `${Math.min(Math.max(value, 0), 100)}%` }} />
                </dd>
              </div>
            );
          })}
        </dl>
      )}

      {(career.degreeKeywords.length > 0 || career.fieldOfStudy) && (
        <div className="flex flex-col gap-1.5">
          <p className="text-xs text-chart-grey">{t("careers.field")}</p>
          <div className="flex flex-wrap gap-1.5">
            {[career.fieldOfStudy, ...career.degreeKeywords].filter(Boolean).map((keyword) => (
              <Badge key={keyword}>{keyword}</Badge>
            ))}
          </div>
        </div>
      )}

      {rejecting ? (
        <div className="flex flex-col gap-2 border-t border-hairline pt-4">
          <label className="text-xs text-chart-grey" htmlFor={`why-${career.id}`}>
            {t("careers.whyNotLabel")}
          </label>
          <input
            id={`why-${career.id}`}
            // eslint-disable-next-line jsx-a11y/no-autofocus -- the student just pressed "Not for me"
            autoFocus
            value={why}
            onChange={(e) => setWhy(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void react(career.id, "not_for_me", why);
                setRejecting(false);
                setWhy("");
              }
              if (e.key === "Escape") {
                setRejecting(false);
                setWhy("");
              }
            }}
            placeholder={t("careers.whyNotHint")}
            className="min-h-9 w-full rounded-control border border-hairline bg-panel px-3 text-sm text-foreground outline-none focus-visible:border-foreground focus-visible:outline-2 focus-visible:outline-signal"
          />
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                void react(career.id, "not_for_me", why);
                setRejecting(false);
                setWhy("");
              }}
            >
              {t("careers.sendReaction")}
            </Button>
            <Button variant="quiet" onClick={() => setRejecting(false)}>
              {t("reset.cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-4">
          <Button variant="quiet" aria-pressed={career.saved} onClick={() => void toggleSaved(career.id)}>
            <Bookmark className={career.saved ? "fill-current" : undefined} aria-hidden="true" />
            {career.saved ? t("careers.saved") : t("careers.save")}
          </Button>
          <Button variant="secondary" onClick={findUniversities}>
            <Globe aria-hidden="true" />
            {t("careers.find")}
          </Button>
          <span className="mx-1 hidden h-5 w-px bg-hairline sm:block" aria-hidden="true" />
          <Button
            variant="quiet"
            aria-pressed={reaction?.reaction === "more_like_this"}
            onClick={() =>
              void react(career.id, reaction?.reaction === "more_like_this" ? null : "more_like_this")
            }
          >
            <ThumbsUp aria-hidden="true" />
            {t("careers.moreLikeThis")}
          </Button>
          <Button
            variant="quiet"
            aria-pressed={reaction?.reaction === "not_for_me"}
            onClick={() => {
              if (reaction?.reaction === "not_for_me") void react(career.id, null);
              else setRejecting(true);
            }}
          >
            <ThumbsDown aria-hidden="true" />
            {t("careers.notForMe")}
          </Button>
        </div>
      )}

    </Panel>
  );
}
