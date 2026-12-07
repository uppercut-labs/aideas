import { useEffect } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";

export function NotFoundPage() {
  useEffect(() => {
    document.title = "Page not found - AIdeas";
  }, []);
  return (
    <main className="grid min-h-dvh place-items-center px-4 text-center">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Page not found</h1>
        <p className="mt-2 text-sm text-muted-foreground">There&rsquo;s nothing at this address.</p>
        <Button asChild variant="outline" className="mt-5">
          <Link to="/ideas">Go to your ideas</Link>
        </Button>
      </div>
    </main>
  );
}
