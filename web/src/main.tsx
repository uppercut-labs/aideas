import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import "./index.css";
import { SignedInLayout } from "@/components/layout";
import { AgentsPage } from "@/pages/agents";
import { IdeaPage } from "@/pages/idea";
import { IdeasPage } from "@/pages/ideas";
import { NotFoundPage } from "@/pages/not-found";
import { SignInPage } from "@/pages/sign-in";

const router = createBrowserRouter([
  { path: "/sign-in", element: <SignInPage /> },
  {
    element: <SignedInLayout />,
    children: [
      { path: "/ideas", element: <IdeasPage /> },
      { path: "/ideas/:id", element: <IdeaPage /> },
      { path: "/agents", element: <AgentsPage /> },
    ],
  },
  { path: "*", element: <NotFoundPage /> },
]);

const root = document.getElementById("root");
if (root === null) {
  throw new Error("The page has no #root element.");
}
createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
