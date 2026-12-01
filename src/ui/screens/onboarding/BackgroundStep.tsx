import { useMemo } from "react";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { DiplomaKind } from "@/core/contracts";
import { Button } from "@/ui/components/ui/button";
import { Combobox } from "@/ui/components/Combobox";
import { Field } from "@/ui/components/Field";
import { Flag } from "@/ui/components/Flag";
import { Input, Select } from "@/ui/components/Input";
import { countryName } from "@/ui/data/countries";
import { countryOptions } from "./options";
import { type Errors, INTAKE_MAX, INTAKE_MIN } from "./draftRules";
import { useOnboardingDraft } from "./useOnboardingDraft";
import { StepHeading, StepSection, useErrorText } from "./StepParts";

const DIPLOMA_KINDS: DiplomaKind[] = ["IB", "AP", "US_HSD", "A_LEVELS", "EUROPEAN_BAC", "NATIONAL"];

/**
 * Step 6 (optional): nationalities (more than one), country of residence, the diploma and the
 * intake year. These decide fee status and recognition, so having them before the first programme
 * page saves "one more answer" questions there. Skip is in the footer and clears all four.
 */
export function BackgroundStep({ errors }: { errors: Errors }) {
  const { t, i18n } = useTranslation("onboarding");
  const errorText = useErrorText(errors);
  const ui = i18n.resolvedLanguage ?? "en";
  const nationalities = useOnboardingDraft((s) => s.nationalities);
  const residence = useOnboardingDraft((s) => s.residence);
  const diplomaKind = useOnboardingDraft((s) => s.diplomaKind);
  const diplomaCountry = useOnboardingDraft((s) => s.diplomaCountry);
  const intakeYear = useOnboardingDraft((s) => s.intakeYear);
  const set = useOnboardingDraft((s) => s.set);
  const options = useMemo(() => countryOptions(ui), [ui]);

  const addNationality = (code: string) => {
    if (nationalities.includes(code)) return;
    set({ nationalities: [...nationalities, code] });
  };
  const removeNationality = (code: string) => {
    set({ nationalities: nationalities.filter((entry) => entry !== code) });
  };

  return (
    <StepSection>
      <StepHeading id="onboarding-background-title" title={t("background.title")} note={t("background.note")} />

      <div className="flex flex-col gap-2">
        <span className="text-[0.8125rem] font-medium text-foreground">{t("background.nationalities")}</span>
        {nationalities.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {nationalities.map((code) => (
              <li
                key={code}
                className="flex items-center gap-2 rounded-pill bg-shoal py-1 pr-1 pl-3 text-sm text-foreground"
              >
                <Flag code={code} />
                <span>{countryName(code, ui)}</span>
                <Button
                  type="button"
                  variant="quiet"
                  size="sm"
                  aria-label={t("background.removeNationality", { country: countryName(code, ui) })}
                  className="size-6 rounded-full p-0"
                  onClick={() => removeNationality(code)}
                >
                  <X aria-hidden="true" className="size-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <Combobox
          id="onboarding-nationality"
          autoFocus
          aria-label={t("background.nationalities")}
          options={options}
          value={null}
          onChange={addNationality}
          placeholder={t("background.addNationality")}
          noMatchesLabel={t("languages.noMatches")}
        />
      </div>

      <div className="grid grid-cols-1 items-start gap-6 sm:grid-cols-2">
        <Field label={t("background.residence")}>
          {(c) => (
            <Combobox
              id={c.id}
              options={options}
              value={residence}
              onChange={(code) => set({ residence: code })}
              placeholder={t("languages.searchPlaceholder")}
              noMatchesLabel={t("languages.noMatches")}
            />
          )}
        </Field>
        <Field label={t("background.intakeYear")} hint={t("background.intakeYearHint")} error={errorText("intakeYear")}>
          {(c) => (
            <Input
              {...c}
              type="number"
              inputMode="numeric"
              min={INTAKE_MIN}
              max={INTAKE_MAX}
              value={intakeYear}
              onChange={(e) => set({ intakeYear: e.target.value })}
            />
          )}
        </Field>
      </div>

      <div className="grid grid-cols-1 items-start gap-6 sm:grid-cols-2">
        <Field label={t("background.diploma")} error={errorText("diplomaKind")}>
          {(c) => (
            <Select
              id={c.id}
              aria-describedby={c["aria-describedby"]}
              aria-invalid={c["aria-invalid"]}
              value={diplomaKind ?? ""}
              onChange={(e) => set({ diplomaKind: (e.target.value || null) as DiplomaKind | null })}
            >
              <option value="">{t("background.diplomaChoose")}</option>
              {DIPLOMA_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {t(`diploma.${kind}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t("background.diplomaCountry")} error={errorText("diplomaCountry")}>
          {(c) => (
            <Combobox
              id={c.id}
              aria-describedby={c["aria-describedby"]}
              invalid={c["aria-invalid"]}
              options={options}
              value={diplomaCountry}
              onChange={(code) => set({ diplomaCountry: code })}
              placeholder={t("languages.searchPlaceholder")}
              noMatchesLabel={t("languages.noMatches")}
            />
          )}
        </Field>
      </div>
    </StepSection>
  );
}
