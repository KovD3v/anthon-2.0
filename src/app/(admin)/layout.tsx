import { MotionProvider } from "@/components/providers/motion-provider";
import { ToastProvider } from "@/components/providers/toast-provider";

export default function AdminGroupLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <MotionProvider>
      {children}
      <ToastProvider />
    </MotionProvider>
  );
}
