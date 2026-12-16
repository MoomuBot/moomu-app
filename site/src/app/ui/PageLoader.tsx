import { Loader } from '@/components/motion/loader';

export function PageLoader({label = 'Loading', size = 'panel'}: {
  label?: string; size?: 'screen' | 'panel' | 'inline';
}) {
  return <div className="page-loader" data-size={size}>
    <Loader variant="ascii" size={size === 'inline' ? 22 : 32} label={label} className="text-muted-foreground"/>
  </div>;
}
