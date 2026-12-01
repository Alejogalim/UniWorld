import { lazy, Suspense, type ReactNode } from 'react';
import { createMemoryRouter, Navigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { AppShell } from '@/ui/layout/AppShell';
import { Spinner } from '@/ui/components/Spinner';
import { FirstLaunchGate, RootRedirect } from './FirstLaunchGate';

/**
 * Each screen is its own chunk. The window opens on one of them (Onboarding on first launch,
 * Counselor after), and the others — with their charts, editors and dialogs — arrive only when a
 * student opens them. The import promises are kept so the Finder can be warmed in the background
 * (see `prefetchFinder`).
 */
const loadOnboarding = () => import('@/ui/screens/Onboarding').then((m) => ({ default: m.OnboardingScreen }));
const loadCounselor = () => import('@/ui/screens/Counselor').then((m) => ({ default: m.CounselorScreen }));
const loadFinder = () => import('@/ui/screens/Finder').then((m) => ({ default: m.FinderScreen }));
const loadProgramme = () =>
  import('@/ui/screens/programme/ProgrammeDetail').then((m) => ({ default: m.ProgrammeScreen }));
const loadMyUnis = () => import('@/ui/screens/MyUnis').then((m) => ({ default: m.MyUnisScreen }));
const loadSettings = () => import('@/ui/screens/Settings').then((m) => ({ default: m.SettingsScreen }));

const OnboardingScreen = lazy(loadOnboarding);
const CounselorScreen = lazy(loadCounselor);
const FinderScreen = lazy(loadFinder);
const ProgrammeScreen = lazy(loadProgramme);
const MyUnisScreen = lazy(loadMyUnis);
const SettingsScreen = lazy(loadSettings);

/**
 * Warms the Finder — its screen chunk plus the 3D and 2D map chunks — after the first frame is on
 * screen. The Finder is the screen the rail invites the student to next, and three.js (the globe)
 * is by far the largest thing the app ever loads; fetching it while the student reads the current
 * screen is what makes the globe appear on the first click. Called once from `main.tsx`, outside
 * React, so StrictMode's development double-mount cannot repeat it.
 */
export function prefetchFinder(): void {
  void loadFinder();
  void import('@/ui/globe/Globe');
  void import('@/ui/map2d/Map2D');
}

/**
 * Warms the two remaining destinations — My universities and Settings — once the first screen has
 * settled. Both chunks are small next to the Finder's, and a cold visit paid for its own chunk
 * inside the navigation (measured on software WebKitGTK: 147 ms to Settings against 48 ms back to
 * the Counselor, whose chunk is already in memory). Called from `main.tsx` after `prefetchFinder`.
 */
export function prefetchScreens(): void {
  void loadMyUnis();
  void loadSettings();
}

/**
 * Suspense boundary per screen. The fallback occupies the whole working column with the app's own
 * spinner, the same box the screen itself fills, so a chunk in flight reserves exactly the space
 * the screen will use: no layout jump, no collapsed column.
 */
function Screen({ children }: { children: ReactNode }) {
  const { t } = useTranslation('common');
  return (
    <Suspense
      fallback={
        <div className="grid h-full w-full place-items-center">
          <Spinner label={t('loading')} />
        </div>
      }
    >
      {children}
    </Suspense>
  );
}

// Desktop app: in-memory history, no URL bar.
export const router = createMemoryRouter([
  {
    element: <FirstLaunchGate />,
    children: [
      { index: true, element: <RootRedirect /> },
      {
        element: <AppShell />,
        children: [
          {
            path: 'onboarding',
            element: (
              <Screen>
                <OnboardingScreen />
              </Screen>
            ),
          },
          {
            path: 'counselor',
            element: (
              <Screen>
                <CounselorScreen />
              </Screen>
            ),
          },
          {
            path: 'finder',
            element: (
              <Screen>
                <FinderScreen />
              </Screen>
            ),
          },
          {
            path: 'finder/programme',
            element: (
              <Screen>
                <ProgrammeScreen />
              </Screen>
            ),
          },
          {
            path: 'my-unis',
            element: (
              <Screen>
                <MyUnisScreen />
              </Screen>
            ),
          },
          {
            path: 'settings',
            element: (
              <Screen>
                <SettingsScreen />
              </Screen>
            ),
          },
        ],
      },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);
