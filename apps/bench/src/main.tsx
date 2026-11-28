import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Outlet, RouterProvider, ScrollRestoration } from 'react-router';
import './index.css';
import { Loading } from '@/components/section';
import { SiteFooter } from '@/components/site-footer';
import { SiteHeader } from '@/components/site-header';
import { TooltipProvider } from '@/components/ui/tooltip';
import Home from '@/routes/home';

const Drive = lazy(() => import('@/routes/drive'));
const Runs = lazy(() => import('@/routes/runs'));
const Run = lazy(() => import('@/routes/run'));
const Rules = lazy(() => import('@/routes/rules'));
const Method = lazy(() => import('@/routes/method'));
const NotFound = lazy(() => import('@/routes/not-found'));

function Layout() {
  return (
    <TooltipProvider delay={600}>
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-[300] focus:rounded-md focus:bg-raised focus:px-4 focus:py-3">
        Skip to content
      </a>
      <SiteHeader />
      <div id="main">
        <Suspense fallback={<Loading />}>
          <Outlet />
        </Suspense>
      </div>
      <SiteFooter />
      <ScrollRestoration />
    </TooltipProvider>
  );
}

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <Home /> },
      { path: '/drive', element: <Drive /> },
      { path: '/runs', element: <Runs /> },
      { path: '/runs/:id', element: <Run /> },
      { path: '/rules', element: <Rules /> },
      { path: '/method', element: <Method /> },
      { path: '*', element: <NotFound /> },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
