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
	import { Plus, Trash, LoaderCircle, RefreshCw, Pencil } from 'lucide-svelte';
	import * as Tooltip from '$lib/components/ui/tooltip';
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
	let activeProjects = $state<ActiveProjectInfo[]>([]);
	let activeTimer: ReturnType<typeof setInterval> | null = null;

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
</script>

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
			<Card.Description>Below you will find a list of all your projects</Card.Description>
		</Card.Header>
		<Card.Content>
			<div
				class="mb-4 rounded-md border p-4 {activeProjects.length > 0
					? 'border-green-300 bg-green-50'
					: 'bg-muted/40'}"
			>
				<div class="flex flex-wrap items-center gap-2">
					<span
						class="inline-block h-2.5 w-2.5 rounded-full {activeProjects.length > 0
							? 'animate-pulse bg-green-500'
							: 'bg-muted-foreground/40'}"
					></span>
					<span class="font-semibold">
						{activeProjects.length > 0
							? `Connected to KiCad (${activeProjects.length} project${activeProjects.length === 1 ? '' : 's'})`
							: 'EZ LCSC Desktop Connector is running'}
					</span>
				</div>
				{#if activeProjects.length > 1}
					<p class="mt-2 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
						Quick Import on LCSC is disabled while multiple KiCad projects are open. Use the
						project list below to choose where a part should go.
					</p>
				{/if}
				{#if activeProjects.length > 0}
					<div class="mt-3 space-y-3">
						{#each activeProjects as activeProject (activeProject.id)}
							<div class="rounded border bg-white/70 p-3">
								<p class="text-sm">
									Open project: <strong>{activeProject.proj_name}</strong>
									<span class="text-muted-foreground"> - {activeProject.dir}</span>
								</p>
								{#if activeProject.parts.length > 0}
									<div class="mt-2">
										<p class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
											Imported parts ({activeProject.parts.length})
										</p>
										<div class="mt-2 flex flex-wrap gap-1.5">
											{#each activeProject.parts as part}
												<span
													class="inline-flex items-center gap-1 rounded-full border border-green-300 bg-white px-2 py-0.5 text-xs font-medium"
												>
													{part.name}
													{#if part.lcsc_code}
														<span class="font-mono text-[10px] text-muted-foreground">
															{part.lcsc_code}
														</span>
													{/if}
												</span>
											{/each}
										</div>
									</div>
								{:else}
									<p class="mt-1 text-sm text-muted-foreground">
										No parts imported into this project yet.
									</p>
								{/if}
							</div>
						{/each}
					</div>
				{:else}
					<p class="mt-1 text-sm text-muted-foreground">
						Open a schematic in KiCad 11 and click the EZ LCSC2KiCAD toolbar action to connect it.
					</p>
				{/if}
			</div>
			<div class="flex flex-row-reverse gap-4">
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
					<Button
						onclick={async () => {
							invoke('add_project_invoke').then((v) => {
								isAddingProject = false;
								window.location.reload();
							});
							isAddingProject = true;
						}}><Plus />Add Project</Button
					>
				{/if}
			</div>
			<Table.Root>
				<Table.Caption>A List of all current & active projects</Table.Caption>
				<Table.Header>
					<Table.Row>
						<Table.Head class="text-left">Project Name</Table.Head>
						<Table.Head class="text-center">Add LCSC</Table.Head>
						<Table.Head class="text-right">Options</Table.Head>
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
						{#each projects as p}
							<Table.Row>
								<Table.Cell class="font-medium">
									<Tooltip.Provider>
										<Tooltip.Root>
											<Tooltip.Trigger
												onclick={() => {
													invoke('open_build_dir_invoke', { dir: p.dir });
												}}>{p.proj_name}</Tooltip.Trigger
											>
											<Tooltip.Content>Click me to open this project's directory</Tooltip.Content>
										</Tooltip.Root>
									</Tooltip.Provider>
								</Table.Cell>
								<Table.Cell>
									<div class="grid grid-cols-5 gap-2">
										<Input class="col-span-3" bind:value={importer} />

										{#if isImporting}
											<div>
												<Button disabled variant="secondary">
													<LoaderCircle class="animate-spin" /> Importing
												</Button>
											</div>
										{:else}
											<Tooltip.Provider>
												<Tooltip.Root>
													<Tooltip.Trigger>
														<Button
															variant="secondary"
															onclick={() => {
																isImporting = true;
																invoke('add_part_by_lcsc_invoke', { id: p.id, c: importer }).then(
																	(v) => {
																		console.log(v);
																		if (v) {
																			toast.success('Part added to ' + p.proj_name, {
																				description: 'LCSC ' + importer + ' Successfully added'
																			});
																			importer = '';
																			isImporting = false;
																		} else {
																			toast.error('Part Failed to Add to ' + p.proj_name, {
																				description:
																					'LCSC ' +
																					importer +
																					' Failed to add, check to make sure part has EASYEDA model'
																			});
																			isImporting = false;
																		}
																	}
																);
															}}><Plus />Import</Button
														></Tooltip.Trigger
													>
													<Tooltip.Content>
														Import the item referenced by the preceding C# into this project
													</Tooltip.Content>
												</Tooltip.Root>
											</Tooltip.Provider>
										{/if}
									</div>
								</Table.Cell>
								<Table.Cell class="flex gap-2 text-right">
									<!-- Edit Project name -->
									<Tooltip.Provider>
										<Tooltip.Root>
											<Tooltip.Trigger>
												<AlertDialog.Root bind:open={editDialogueOpen}>
													<AlertDialog.Trigger>
														<Button><Pencil /> Edit</Button>
													</AlertDialog.Trigger>
													<AlertDialog.Content>
														<AlertDialog.Header>
															<AlertDialog.Title>What would you like it to be?</AlertDialog.Title>
															<AlertDialog.Description>
																This will change the name of the project inside of this application.
																This name will also be visible on the LCSC page.

																<Input
																	placeholder={projectNames.name.at(
																		Math.round(Math.random() * (projectNames.name.length - 1))
																	)}
																	bind:value={newProjectName}
																/>
															</AlertDialog.Description>
														</AlertDialog.Header>
														<AlertDialog.Footer>
															<AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
															<AlertDialog.Action
																onclick={() => {
																	console.log('Editing the project', {
																		original: p.proj_name,
																		new: newProjectName
																	});
																	invoke('edit_project_invoke', {
																		original: p.proj_name,
																		new: newProjectName
																	});
																	newProjectName = '';
																	editDialogueOpen = false;
																	window.location.reload();
																}}>Continue</AlertDialog.Action
															>
														</AlertDialog.Footer>
													</AlertDialog.Content>
												</AlertDialog.Root>
											</Tooltip.Trigger>
											<Tooltip.Content>
												<p>Edit project name (only changes project name in-app)</p>
											</Tooltip.Content>
										</Tooltip.Root>
									</Tooltip.Provider>

									{#if removingProjectId == p.id}
										<Button disabled variant="destructive">
											<LoaderCircle class="animate-spin" />
											Deleting
										</Button>
									{:else}
										<Tooltip.Provider>
											<Tooltip.Root>
												<Tooltip.Trigger>
													<Button
														variant="destructive"
														onclick={() => {
															removingProjectId = p.id;
															invoke('delete_project_invoke', { id: p.id }).then((v) => {
																window.location.reload();
																setTimeout(() => {
																	removingProjectId = '';
																}, 5000);
															});
														}}><Trash />Delete</Button
													></Tooltip.Trigger
												>
												<Tooltip.Content>
													Remove project from this project list, (this does not delete project
													files!)
												</Tooltip.Content>
											</Tooltip.Root>
										</Tooltip.Provider>
									{/if}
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
				<Button
					onclick={async () => {
						invoke('add_project_invoke').then((v) => {
							isAddingProject = false;
							window.location.reload();
						});
						isAddingProject = true;
					}}><Plus />Add Project</Button
				>
			{/if}
		</Card.Footer>
	</Card.Root>
</div>
