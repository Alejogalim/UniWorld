import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Slider } from "@/ui/components/Slider";
import { Button } from "@/ui/components/ui/button";
import { useProfile } from "@/store/profile";
import { counselorCoverage, useCounselor } from "./useCounselor";

const DIMENSIONS = ["passions", "strengths", "goals", "earning"] as const;

/** Importance sliders, the career-ideas trigger, and the clear-chat action. */
export function PrioritiesPanel() {
  const { t } = useTranslation("counselor");
  const weights = useCounselor((s) => s.weights);
  const setWeight = useCounselor((s) => s.setWeight);
  const status = useCounselor((s) => s.status);
  const profile = useProfile((s) => s.profile);
  const generateCareers = useCounselor((s) => s.generateCareers);
  const reset = useCounselor((s) => s.reset);
  const [confirming, setConfirming] = useState(false);

  const coverage = counselorCoverage(profile);
  const idle = status === "idle";
  const areaNames = coverage.missing.map((area) => t(`profile.areas.${area}`)).join(", ");

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 className="text-[1.0625rem] leading-[1.35] font-semibold tracking-[-0.005em]">{t("priorities.title")}</h2>
        <p className="text-sm leading-[1.55] text-chart-grey">{t("priorities.hint")}</p>
      </div>

      <div className="flex flex-col gap-4">
        {DIMENSIONS.map((dimension) => (
          <Slider
            key={dimension}
            label={t(`priorities.${dimension}`)}
            value={weights[dimension]}
            onValueChange={(value) => setWeight(dimension, value)}
          />
        ))}
      </div>

      <div className="flex flex-col gap-3">
        <Button
          className="w-full"
          disabled={!coverage.complete || !idle}
          onClick={() => void generateCareers()}
        >
          {t("priorities.show")}
        </Button>
        {!coverage.complete && (
          <p className="text-xs leading-[1.5] text-chart-grey">
            {t("priorities.locked", { areas: areaNames })}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-3 border-t border-hairline pt-6">
        {!confirming ? (
          <Button variant="secondary" className="w-full" disabled={!idle} onClick={() => setConfirming(true)}>
            {t("reset.start")}
          </Button>
        ) : (
          <div className="flex flex-col gap-3">
            <p className="text-sm leading-[1.55] text-foreground">{t("reset.line")}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                disabled={!idle}
                onClick={() => {
                  setConfirming(false);
                  void reset();
                }}
              >
                {t("reset.confirm")}
              </Button>
              <Button variant="quiet" onClick={() => setConfirming(false)}>
                {t("reset.cancel")}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
