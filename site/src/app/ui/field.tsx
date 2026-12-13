// The brand field: moomu's blue-to-mist backdrop, drawn live with beUI's
// ShaderBackground (mesh gradient). It holds still for reduced motion.
import { ShaderBackground } from '@/components/motion/shader-background';
import { cn } from '@/lib/utils';

const COLORS = ['#0a17c4', '#1129d3', '#1129d3', '#5a73ee', '#d7e8dd'];

export function Field({ className, still = false }: { className?: string; still?: boolean }) {
  return (
    <div aria-hidden className={cn('pointer-events-none absolute inset-0 overflow-hidden bg-blue', className)}>
      <ShaderBackground variant="mesh-gradient" colors={COLORS} distortion={0.85} swirl={0.35} speed={still ? 0 : 0.12} />
    </div>
  );
}
