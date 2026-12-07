import { LogOut } from "lucide-react";
import { useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router";
import { SessionProvider, useSessionEmail } from "@/components/session";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

function navClass({ isActive }: { isActive: boolean }): string {
  return cn(
    "inline-flex h-9 items-center rounded-md px-3 text-sm font-medium transition-colors pointer-coarse:h-11",
    "outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
    isActive
      ? "bg-secondary text-foreground"
      : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
  );
}

function Header() {
  const email = useSessionEmail();
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);

  async function signOut() {
    setSigningOut(true);
    try {
      await fetch("/api/auth/sign-out", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
    } finally {
      navigate("/sign-in", { replace: true });
    }
  }

  return (
    <header className="sticky top-0 z-20 border-b bg-background/90 backdrop-blur supports-[backdrop-filter]:bg-background/75">
      <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2">
        <NavLink
          to="/ideas"
          className="rounded-md font-serif text-xl font-bold outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          AIdeas
        </NavLink>
        <nav aria-label="Main" className="flex items-center gap-1">
          <NavLink to="/ideas" end={false} className={navClass}>
            Ideas
          </NavLink>
          <NavLink to="/agents" className={navClass}>
            Agents
          </NavLink>
        </nav>
        <div className="ml-auto flex min-w-0 items-center gap-2">
          {email !== null && (
            <span
              className="hidden truncate text-sm text-muted-foreground sm:inline"
              translate="no"
            >
              {email}
            </span>
          )}
          <Button variant="ghost" onClick={signOut} disabled={signingOut} aria-busy={signingOut}>
            <LogOut aria-hidden="true" />
            {signingOut ? "Signing out…" : "Sign out"}
          </Button>
        </div>
      </div>
    </header>
  );
}

/** Every signed-in page: skip link, header and the page in a readable column. */
export function SignedInLayout() {
  return (
    <SessionProvider>
      <a
        href="#main"
        className="sr-only z-30 rounded-md bg-primary px-4 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:inline-flex focus:min-h-11 focus:items-center"
      >
        Skip to content
      </a>
      <Header />
      <main id="main" tabIndex={-1} className="mx-auto max-w-3xl px-4 pt-6 pb-16 outline-none">
        <Outlet />
      </main>
    </SessionProvider>
  );
}
