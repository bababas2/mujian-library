import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './context/AuthContext.jsx';
import AppLayout from './components/AppLayout.jsx';
import LoginPage from './pages/LoginPage.jsx';
import InvitePage from './pages/InvitePage.jsx';
import DashboardPage from './pages/DashboardPage.jsx';
import LibraryPage from './pages/LibraryPage.jsx';
import TitleDetailPage from './pages/TitleDetailPage.jsx';
import PlayerPage from './pages/PlayerPage.jsx';
import SubtitlesPage from './pages/SubtitlesPage.jsx';
import SourcesPage from './pages/SourcesPage.jsx';
import ProfilePage from './pages/ProfilePage.jsx';
import AdminPage from './pages/AdminPage.jsx';
import TitleFormPage from './pages/TitleFormPage.jsx';
import NotFoundPage from './pages/NotFoundPage.jsx';

function FullPageLoading() {
  return <div className="full-page-loading"><span className="loading-mark" />正在打开幕间…</div>;
}

function Protected({ children, admin = false }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <FullPageLoading />;
  if (!user) return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  if (admin && user.role !== 'admin') return <Navigate to="/" replace />;
  return children;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/invite/:token" element={<InvitePage />} />
      <Route element={<Protected><AppLayout /></Protected>}>
        <Route index element={<DashboardPage />} />
        <Route path="/library" element={<LibraryPage />} />
        <Route path="/titles/new" element={<TitleFormPage />} />
        <Route path="/titles/:id" element={<TitleDetailPage />} />
        <Route path="/titles/:id/edit" element={<TitleFormPage />} />
        <Route path="/watch/:episodeId" element={<PlayerPage />} />
        <Route path="/subtitles" element={<SubtitlesPage />} />
        <Route path="/sources" element={<SourcesPage />} />
        <Route path="/profile" element={<ProfilePage />} />
        <Route path="/admin" element={<Protected admin><AdminPage /></Protected>} />
      </Route>
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
