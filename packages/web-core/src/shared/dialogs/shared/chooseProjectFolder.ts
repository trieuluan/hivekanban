import { FolderPickerDialog } from '@/shared/dialogs/shared/FolderPickerDialog';

export async function chooseProjectFolder(
  title: string,
  description: string,
  projectOverrides?: Record<string, string | undefined>
) {
  let branch = '';
  const path = await FolderPickerDialog.show({
    title,
    description,
    projectOverrides,
    onProjectBranch: (choice) => {
      branch = choice;
    },
  });
  return path ? { path, branch } : null;
}
