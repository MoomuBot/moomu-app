// Moomu's charcoal and green backdrop, drawn live with beUI's
// ShaderBackground (mesh gradient). It holds still for reduced motion.
import { ShaderBackground } from '@/components/motion/shader-background';
import { cn } from '@/lib/utils';

const COLORS = ['#121212', '#1c1c1c', '#1c1c1c', '#30400f', '#426000'];

export function Field({ className, still = false }: { className?: string; still?: boolean }) {
  return (
    <div aria-hidden className={cn('pointer-events-none absolute inset-0 overflow-hidden bg-[#121212]', className)}>
      <ShaderBackground variant="mesh-gradient" colors={COLORS} distortion={0.85} swirl={0.35} speed={still ? 0 : 0.12} />
    </div>
  );
}
