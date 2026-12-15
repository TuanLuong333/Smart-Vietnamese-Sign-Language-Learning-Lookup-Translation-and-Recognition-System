import { useState, type ComponentPropsWithoutRef } from "react";
import { Button } from "@/components/ui/button";

export default function SignVideo({
  src,
  ...props
}: Omit<ComponentPropsWithoutRef<"video">, "children" | "onError">) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (!src || failedSrc === src) {
    return (
      <div className="flex min-h-32 w-full flex-col items-center justify-center gap-3 bg-muted px-4 py-5 text-center text-sm text-muted-foreground">
        <p role="status">{src ? "This sign video could not load." : "No sign video is available."}</p>
        {src && (
          <Button type="button" size="sm" variant="outline" onClick={(event) => {
            event.stopPropagation();
            setFailedSrc(null);
          }}>
            Retry video
          </Button>
        )}
      </div>
    );
  }

  return <video {...props} src={src} onError={() => setFailedSrc(src)} />;
}
