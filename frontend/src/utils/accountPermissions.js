export const canManageAccount = (role) => role === 'owner' || role === 'administrator';

export const isPlatformAdmin = (user) =>
  user?.systemRole === 'platform_admin' || (user?.systemRole === undefined && user?.role === 'owner');

export const accountRoleLabels = {
  owner: 'Owner',
  administrator: 'Administrator',
  editor: 'Editor',
};

const accountManagementFallbacks = {
  inventory: 'channels',
  inventoryCreate: 'channels',
  reportIntegrations: 'reporting',
};

export const getAccessibleAccountPage = (page, role) =>
  canManageAccount(role) ? page : (accountManagementFallbacks[page] ?? page);
