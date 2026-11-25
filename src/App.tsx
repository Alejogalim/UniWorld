import { useEffect } from 'react';
import { RouterProvider } from 'react-router';
import i18n from '@/i18n';
import { sweepDeadlines } from '@/store/deadlineNotify';
import { router } from '@/app/router';

function App() {
  // Deadline reminders: one sweep now, one per day while the window stays open. Never throws.
  useEffect(() => {
    void sweepDeadlines(i18n.language);
    const timer = setTimeout(() => void sweepDeadlines(i18n.language), 24 * 60 * 60 * 1000);
    return () => clearTimeout(timer);
  }, []);

  return <RouterProvider router={router} />;
}

export default App;
