<script lang="ts">
	import LightSwitch from '$lib/components/custom/lightSwitch.svelte';
	import * as Card from '$lib/components/ui/card';
	import * as Table from '$lib/components/ui/table';
	import { invoke } from '@tauri-apps/api/tauri';
	import { onDestroy, onMount } from 'svelte';
	import type { ActiveProjectInfo, Project } from './types';
	import { Button } from '$lib/components/ui/button';
	import { Skeleton } from '$lib/components/ui/skeleton';
	import { Input } from '$lib/components/ui/input';
	import {
		Plus,
		Trash,
		LoaderCircle,
		RefreshCw,
		Pencil,
		Menu,
		FileText
	} from 'lucide-svelte';
	import { toast } from 'svelte-sonner';
	import SettingsSheet from '$lib/components/custom/settingsSheet.svelte';
	import * as AlertDialog from '$lib/components/ui/alert-dialog';
	import * as projectNames from '$lib/projectNames.json';

	let projects_ = invoke('get_projects_invoke') as Promise<Project[]>;
	let importer = $state('');
	let isImporting = $state(false);
	let isAddingProject = $state(false);
	let removingProjectId = $state('');

	let newProjectName = $state('');
	let editDialogueOpen = $state(false);
	let editProject = $state<Project | null>(null);

	let activeProjects = $state<ActiveProjectInfo[]>([]);
	let activeTimer: ReturnType<typeof setInterval> | null = null;
	let activeIds = $derived(new Set(activeProjects.map((project) => String(project.id))));

	let menuProject = $state<Project | null>(null);
	let menuPosition = $state({ top: 0, left: 0 });

	async function refreshActiveProjects() {
		try {
			const result = await invoke('get_active_projects_invoke');
			activeProjects = Array.isArray(result) ? (result as ActiveProjectInfo[]) : [];
		} catch (err) {
			console.error('Could not read active KiCad projects', err);
		}
	}

	onMount(() => {
		refreshActiveProjects();
		activeTimer = setInterval(refreshActiveProjects, 2000);
	});

	onDestroy(() => {
		if (activeTimer) clearInterval(activeTimer);
	});

	function isActive(project: Project) {
		return activeIds.has(String(project.id));
	}

	function toggleMenu(event: MouseEvent, project: Project) {
		event.stopPropagation();
		if (menuProject?.id === project.id) {
			menuProject = null;
			return;
		}
		const button = event.currentTarget as HTMLElement;
		const rect = button.getBoundingClientRect();
		const menuWidth = 176;
		menuPosition = {
			top: rect.bottom + 4,
			left: Math.max(8, rect.right - menuWidth)
		};
		menuProject = project;
	}

	function beginEdit(project: Project) {
		menuProject = null;
		editProject = project;
		newProjectName = project.proj_name;
		editDialogueOpen = true;
	}

	async function saveEdit() {
		const project = editProject;
		if (!project) {
			editDialogueOpen = false;
			return;
		}
		const newName = newProjectName.trim();
		if (!newName || newName === project.proj_name) {
			editDialogueOpen = false;
			editProject = null;
			newProjectName = '';
			return;
		}
		try {
			await invoke('edit_project_invoke', {
				original: project.proj_name,
				new: newName
			});
			editDialogueOpen = false;
			editProject = null;
			newProjectName = '';
			window.location.reload();
		} catch (err) {
			toast.error('Could not rename project', { description: String(err) });
		}
	}

	async function deleteProject(project: Project) {
		if (removingProjectId) return;
		removingProjectId = project.id;
		try {
			await invoke('delete_project_invoke', { id: project.id });
			window.location.reload();
		} catch (err) {
			removingProjectId = '';
			toast.error('Could not remove project', { description: String(err) });
		}
	}

	async function addProject() {
		if (isAddingProject) return;
		isAddingProject = true;
		try {
			await invoke('add_project_invoke');
			window.location.reload();
		} catch (err) {
			isAddingProject = false;
			toast.error('Could not add project', { description: String(err) });
		}
	}

	async function importPart(project: Project) {
		if (isImporting) return;
		const code = importer.trim();
		if (!code) {
			toast.error('Enter an LCSC part number', {
				description: 'Use a value like C123456.'
			});
			return;
		}
		isImporting = true;
		try {
			const added = await invoke('add_part_by_lcsc_invoke', { id: project.id, c: code });
			if (added) {
				toast.success('Part added to ' + project.proj_name, {
					description: 'LCSC ' + code + ' successfully added'
				});
				importer = '';
			} else {
				toast.error('Part failed to add to ' + project.proj_name, {
					description:
						'LCSC ' +
						code +
						' failed to add; check that the part has an EasyEDA model/footprint.'
				});
			}
		} catch (err) {
			toast.error('Import failed', { description: String(err) });
		} finally {
			isImporting = false;
		}
	}
</script>

<svelte:window
	onclick={() => (menuProject = null)}
	onkeydown={(event) => {
		if (event.key === 'Escape') menuProject = null;
	}}
	onresize={() => (menuProject = null)}
	onscroll={() => (menuProject = null)}
/>

<div class="container m-auto mt-4">
	<Card.Root>
		<Card.Header>
			<Card.Title>
				<div class="grid grid-cols-2">
					<h2>LCSC 2 KiCAD</h2>
					<div class="flex flex-row-reverse">
						<SettingsSheet></SettingsSheet>
						<LightSwitch></LightSwitch>
					</div>
				</div>
			</Card.Title>
			<Card.Description>
				All projects. A green dot marks projects currently open in KiCad.
			</Card.Description>
		</Card.Header>
		<Card.Content>
			<div class="mb-4 flex flex-row-reverse gap-4">
				<Button
					onclick={() => {
						window.location.reload();
					}}><RefreshCw /> Refresh</Button
				>

				{#if isAddingProject}
					<Button disabled>
						<LoaderCircle class="animate-spin" />
						Follow Prompts
					</Button>
				{:else}
					<Button onclick={addProject}><Plus />Add Project</Button>
				{/if}
			</div>
			<Table.Root>
				<Table.Caption>A List of all current &amp; active projects</Table.Caption>
				<Table.Header>
					<Table.Row>
						<Table.Head class="text-left">Project Name</Table.Head>
						<Table.Head class="text-center">Add LCSC</Table.Head>
						<Table.Head class="w-[64px] text-right">Options</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#await projects_}
						<div class="flex items-center space-x-4">
							<Skeleton class="h-8 w-[300px]" />
							<div class="space-y-2">
								<Skeleton class="h-4 w-[250px]" />
								<Skeleton class="h-4 w-[250px]" />
								<Skeleton class="h-4 w-[250px]" />
								<Skeleton class="h-4 w-[250px]" />
							</div>
						</div>
					{:then projects}
						{#each projects as p (p.id)}
							<Table.Row>
								<Table.Cell class="font-medium">
									<div class="flex items-center gap-2">
										<span
											class="inline-block h-2.5 w-2.5 shrink-0 rounded-full {isActive(p)
												? 'bg-green-500 shadow-[0_0_0_3px_rgba(34,197,94,0.18)]'
												: 'bg-transparent'}"
											title={isActive(p) ? 'Open in KiCad' : undefined}
											aria-label={isActive(p) ? 'Open in KiCad' : undefined}
										></span>
										<button
											type="button"
											class="text-left font-medium hover:underline"
											title="Open this project's directory"
											onclick={() => invoke('open_build_dir_invoke', { dir: p.dir })}
										>
											{p.proj_name}
										</button>
									</div>
									{#if p.dir}
										<div
											class="ml-[18px] mt-0.5 max-w-[380px] truncate text-xs text-muted-foreground"
											title={p.dir}
										>
											{p.dir}
										</div>
									{/if}
								</Table.Cell>
								<Table.Cell>
									<div class="flex items-center justify-center gap-2">
										<Input
											class="max-w-[160px]"
											placeholder="C123456"
											aria-label={`LCSC part number for ${p.proj_name}`}
											bind:value={importer}
										/>
										<Button
											variant="secondary"
											disabled={isImporting}
											onclick={() => importPart(p)}
										>
											{#if isImporting}
												<LoaderCircle class="animate-spin" /> Importing
											{:else}
												<Plus /> Import
											{/if}
										</Button>
									</div>
								</Table.Cell>
								<Table.Cell class="text-right">
									<Button
										variant="ghost"
										size="icon"
										aria-label={`Options for ${p.proj_name}`}
										aria-haspopup="menu"
										aria-expanded={menuProject?.id === p.id}
										onclick={(event) => toggleMenu(event, p)}
									>
										<Menu />
									</Button>
								</Table.Cell>
							</Table.Row>
						{/each}
					{/await}
				</Table.Body>
			</Table.Root>
		</Card.Content>
		<Card.Footer>
			{#if isAddingProject}
				<Button disabled>
					<LoaderCircle class="animate-spin" />
					Follow Prompts
				</Button>
			{:else}
				<Button onclick={addProject}><Plus />Add Project</Button>
			{/if}
		</Card.Footer>
	</Card.Root>
</div>

{#if menuProject}
	<div
		class="bg-popover text-popover-foreground fixed z-50 w-44 rounded-md border p-1 shadow-md"
		style={`top: ${menuPosition.top}px; left: ${menuPosition.left}px;`}
		role="menu"
		tabindex="-1"
		onclick={(event) => event.stopPropagation()}
		onkeydown={(event) => {
			if (event.key === 'Escape') menuProject = null;
			event.stopPropagation();
		}}
	>
		<a
			href={`/project?id=${encodeURIComponent(menuProject.id)}`}
			class="hover:bg-accent hover:text-accent-foreground flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none"
			role="menuitem"
			onclick={() => (menuProject = null)}
		>
			<FileText class="size-4" />
			Show BOM
		</a>
		<button
			type="button"
			class="hover:bg-accent hover:text-accent-foreground flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm outline-none"
			role="menuitem"
			onclick={() => {
				const project = menuProject;
				if (project) beginEdit(project);
			}}
		>
			<Pencil class="size-4" />
			Edit
		</button>
		<button
			type="button"
			class="text-destructive hover:bg-accent flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm outline-none disabled:pointer-events-none disabled:opacity-50"
			role="menuitem"
			disabled={removingProjectId === menuProject.id}
			onclick={() => {
				const project = menuProject;
				menuProject = null;
				if (project) deleteProject(project);
			}}
		>
			{#if removingProjectId === menuProject.id}
				<LoaderCircle class="size-4 animate-spin" />
			{:else}
				<Trash class="size-4" />
			{/if}
			Delete
		</button>
	</div>
{/if}

<AlertDialog.Root bind:open={editDialogueOpen}>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>What would you like it to be?</AlertDialog.Title>
			<AlertDialog.Description>
				This changes the project name inside this application. The new name also appears on the
				LCSC page.
				<Input
					class="mt-3"
					placeholder={editProject?.proj_name ??
						projectNames.name.at(Math.round(Math.random() * (projectNames.name.length - 1)))}
					bind:value={newProjectName}
				/>
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
			<AlertDialog.Action onclick={saveEdit}>Continue</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
