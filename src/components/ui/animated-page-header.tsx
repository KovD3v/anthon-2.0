interface AnimatedPageHeaderProps {
  title: string;
  description?: string;
}

export function AnimatedPageHeader({
  title,
  description,
}: AnimatedPageHeaderProps) {
  return (
    <div className="enter-up">
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
      {description && (
        <p className="text-sm text-muted-foreground mt-1">{description}</p>
      )}
    </div>
  );
}
