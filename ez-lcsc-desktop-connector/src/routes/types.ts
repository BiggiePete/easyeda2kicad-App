export interface Project {
	id: string;
	proj_name: string;
	dir: string;
}

export interface ImportedPart {
	name: string;
	lcsc_code?: string | null;
}

export interface ActiveProjectInfo extends Project {
	parts: ImportedPart[];
}

export interface ProjectDetails {
	project: Project;
	parts: ImportedPart[];
}
