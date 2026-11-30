import { useTranslation } from 'react-i18next';
import { SegmentedControl } from '@/ui/components/SegmentedControl';
import type { MapMode } from './mode';

interface MapModeToggleProps {
  mode: MapMode;
  onChange: (mode: MapMode) => void;
  disabled?: boolean;
}

/**
 * The 3D / 2D switch that lives above the Atlas dock. It is a plain segmented control
 * (DESIGN: a pill track on shoal, the chosen segment raised on the panel fill) so it reads
 * as part of the Finder rather than a floating widget.
 */
export function MapModeToggle({ mode, onChange, disabled = false }: MapModeToggleProps) {
  const { t } = useTranslation('finder');
  return (
    <SegmentedControl
      aria-label={t('map.view')}
      value={mode}
      onChange={onChange}
      className="pointer-events-auto"
      options={[
        { value: '3d', label: t('map.threeD'), disabled },
        { value: '2d', label: t('map.twoD'), disabled },
      ]}
    />
  );
}
