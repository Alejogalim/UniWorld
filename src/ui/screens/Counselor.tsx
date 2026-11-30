import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { EmptyState } from "@/ui/components/EmptyState";
import { ErrorNote } from "@/ui/components/ErrorNote";
import { ProgressLine } from "@/ui/components/ProgressLine";
import { Button } from "@/ui/components/ui/button";
import { useProfile } from "@/store/profile";
import { CareerList } from "./counselor/CareerList";
import { ChatPane } from "./counselor/ChatPane";
import { PrioritiesPanel } from "./counselor/PrioritiesPanel";
import { ProfilePanel } from "./counselor/ProfilePanel";
import { useCounselor } from "./counselor/useCounselor";

/** The counselor (plan 43): the conversation, the profile it builds, priorities and career ideas. */
export function CounselorScreen() {
  const { t } = useTranslation(["counselor", "common"]);
  const navigate = useNavigate();
  const profile = useProfile((s) => s.profile);
  const profileLoaded = useProfile((s) => s.loaded);
  const loaded = useCounselor((s) => s.loaded);
  const ensureLoaded = useCounselor((s) => s.ensureLoaded);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    ensureLoaded().catch((err: unknown) => {
      setLoadError(err instanceof Error ? err.message : String(err));
    });
  }, [ensureLoaded]);

  if (profileLoaded && !profile) {
    return (
      <div className="max-w-[1120px] px-12 py-8">
        <EmptyState
          title={t("noProfile.title")}
          description={t("noProfile.description")}
          action={<Button onClick={() => navigate("/onboarding")}>{t("noProfile.action")}</Button>}
        />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="max-w-[1120px] px-12 py-8">
        <ErrorNote message={loadError} />
      </div>
    );
  }

  if (!loaded) {
    return (
      <div className="max-w-[1120px] px-12 py-8">
        <ProgressLine message={t("common:loading")} />
      </div>
    );
  }

  return (
    <div className="px-8 pt-8 pb-3 min-[1100px]:px-14">
      <div className="mx-auto grid w-full max-w-[76rem] grid-cols-1 gap-10 min-[1100px]:grid-cols-[minmax(0,44rem)_20rem] min-[1100px]:justify-center">
        <div className="flex min-w-0 flex-col gap-8">
          <ChatPane />
          <CareerList />
        </div>
        <aside className="flex flex-col gap-8 border-t border-hairline pt-8 min-[1100px]:sticky min-[1100px]:top-8 min-[1100px]:max-h-[calc(100vh-4rem)] min-[1100px]:overflow-y-auto min-[1100px]:border-t-0 min-[1100px]:pt-0">
          <ProfilePanel />
          <PrioritiesPanel />
        </aside>
      </div>
    </div>
  );
}
