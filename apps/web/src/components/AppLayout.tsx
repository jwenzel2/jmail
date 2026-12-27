import {
  ActionIcon,
  AppShell,
  Avatar,
  Button,
  Group,
  Menu,
  Text,
  Title,
  UnstyledButton,
} from '@mantine/core';
import {
  IconAddressBook,
  IconCalendar,
  IconLogout,
  IconMail,
  IconMenu2,
  IconSettings,
  IconShieldCog,
} from '@tabler/icons-react';
import { useCallback, useEffect, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { CurrentUser } from '@jmail/shared';
import { emptyFolder } from '../api/mail';
import { useBranding } from '../hooks/useBranding';
import { useMailEvents } from '../hooks/useMail';
import { usePrefs } from '../hooks/usePrefs';
import { useLogout } from '../hooks/useSession';
import { playSound, unlockAudio } from '../utils/sounds';
import { isTabLeader, startTabLeaderElection } from '../utils/tabLeader';
import { PrefsEffects } from './PrefsEffects';
import { ReminderCenter } from './ReminderCenter';

function NavButton({ to, icon, label }: { to: string; icon: ReactNode; label: string }) {
  const { pathname } = useLocation();
  const active = pathname === to;
  return (
    <Button
      component={Link}
      to={to}
      size="xs"
      variant={active ? 'light' : 'subtle'}
      leftSection={icon}
    >
      {label}
    </Button>
  );
}

export function AppLayout({ user, children }: { user: CurrentUser; children: ReactNode }) {
  const branding = useBranding();
  const logoutNow = useLogout();
  const prefs = usePrefs();
  const logout = () => {
    if (!prefs.mailbox.emptyTrashOnLogout) {
      logoutNow();
      return;
    }
    // Best effort: a failure to empty Trash must never block signing out.
    void emptyFolder('trash')
      .catch(() => undefined)
      .finally(logoutNow);
  };
  useEffect(startTabLeaderElection, []);
  // Start audio on the first interaction so sounds also play in a background tab.
  useEffect(() => {
    const unlock = () => {
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
      unlockAudio();
    };
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('keydown', unlock, true);
    return () => {
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
    };
  }, []);
  const newMailSound = prefs.notifications.newMail;
  const onNewMail = useCallback(() => {
    if (newMailSound.enabled && isTabLeader()) {
      void playSound(newMailSound.soundId, newMailSound.volume);
    }
  }, [newMailSound.enabled, newMailSound.soundId, newMailSound.volume]);
  useMailEvents(onNewMail);

  const initials = (user.displayName ?? user.email).slice(0, 2).toUpperCase();

  const navItems: { to: string; icon: ReactNode; label: string }[] = [
    { to: '/', icon: <IconMail size={16} />, label: 'Mail' },
    { to: '/contacts', icon: <IconAddressBook size={16} />, label: 'Contacts' },
    { to: '/calendar', icon: <IconCalendar size={16} />, label: 'Calendar' },
    { to: '/settings', icon: <IconSettings size={16} />, label: 'Settings' },
    ...(user.isAdmin
      ? [{ to: '/admin/spam', icon: <IconShieldCog size={16} />, label: 'Admin' }]
      : []),
  ];

  return (
    <AppShell header={{ height: 56 }} padding={0}>
      <PrefsEffects />
      <ReminderCenter />
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group gap="lg" wrap="nowrap">
            {/* Burger nav for phones; the inline nav appears from `sm` up. */}
            <Menu position="bottom-start" withArrow>
              <Menu.Target>
                <ActionIcon variant="subtle" aria-label="Navigation" hiddenFrom="sm">
                  <IconMenu2 size={20} />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                {navItems.map((item) => (
                  <Menu.Item key={item.to} component={Link} to={item.to} leftSection={item.icon}>
                    {item.label}
                  </Menu.Item>
                ))}
              </Menu.Dropdown>
            </Menu>
            <Group gap="sm" wrap="nowrap">
              {branding.logoUrl ? (
                <img src={branding.logoUrl} alt={branding.appName} height={28} />
              ) : null}
              <Title order={4} c={branding.primaryColor}>
                {branding.appName}
              </Title>
            </Group>
            <Group gap={4} wrap="nowrap" visibleFrom="sm">
              {navItems.map((item) => (
                <NavButton key={item.to} to={item.to} icon={item.icon} label={item.label} />
              ))}
            </Group>
          </Group>

          <Menu position="bottom-end" withArrow>
            <Menu.Target>
              <UnstyledButton>
                <Group gap="xs">
                  <Avatar color={branding.primaryColor} radius="xl" size={32}>
                    {initials}
                  </Avatar>
                  <Text size="sm" visibleFrom="sm">
                    {user.email}
                  </Text>
                </Group>
              </UnstyledButton>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Label>{user.email}</Menu.Label>
              {user.isAdmin ? (
                <>
                  <Menu.Item component={Link} to="/admin/aliases">
                    Aliases
                  </Menu.Item>
                  <Menu.Item component={Link} to="/admin/branding">
                    Branding
                  </Menu.Item>
                  <Menu.Item component={Link} to="/admin/audit">
                    Audit log
                  </Menu.Item>
                  <Menu.Divider />
                </>
              ) : null}
              <Menu.Item leftSection={<IconLogout size={16} />} onClick={logout}>
                Sign out
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
        </Group>
      </AppShell.Header>
      <AppShell.Main>{children}</AppShell.Main>
    </AppShell>
  );
}
