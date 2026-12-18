import { useMantineColorScheme } from '@mantine/core';
import { useEffect } from 'react';
import { useMigrateLegacyPrefs, usePrefs, usePrefsLoaded } from '../hooks/usePrefs';

/** Applies app-wide preferences (theme) once the signed-in user's prefs load. */
export function PrefsEffects() {
  const prefs = usePrefs();
  const loaded = usePrefsLoaded();
  const { setColorScheme } = useMantineColorScheme();
  useMigrateLegacyPrefs();

  useEffect(() => {
    if (loaded) setColorScheme(prefs.appearance.colorScheme);
  }, [loaded, prefs.appearance.colorScheme, setColorScheme]);

  return null;
}
