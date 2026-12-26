import * as path from "path";
import { CancellationToken, commands, EventEmitter, ExtensionContext, Range, TreeDataProvider, TreeItem, window, workspace } from "vscode";
import { isMap, isScalar, parseDocument } from "yaml";
import { Event } from "../../act";
import { act } from "../../extension";
import { Utils } from "../../utils";
import { WorkflowsManager } from "../../workflowsManager";
import { GithubLocalActionsTreeItem } from "../githubLocalActionsTreeItem";
import JobTreeItem from "./job";
import WorkflowTreeItem from "./workflow";
import WorkspaceFolderWorkflowsTreeItem from "./workspaceFolderWorkflows";

export default class WorkflowsTreeDataProvider implements TreeDataProvider<GithubLocalActionsTreeItem> {
    private _onDidChangeTreeData = new EventEmitter<GithubLocalActionsTreeItem | undefined | null | void>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
    static VIEW_ID = 'workflows';

    constructor(context: ExtensionContext) {
        context.subscriptions.push(
            commands.registerCommand('githubLocalActions.runAllWorkflows', async (workspaceFolderWorkflowsTreeItem?: WorkspaceFolderWorkflowsTreeItem) => {
                const workspaceFolder = await Utils.getWorkspaceFolder(workspaceFolderWorkflowsTreeItem?.workspaceFolder);
                if (workspaceFolder) {
                    await act.runAllWorkflows(workspaceFolder);
                }
            }),
            commands.registerCommand('githubLocalActions.runEvent', async (workspaceFolderWorkflowsTreeItem?: WorkspaceFolderWorkflowsTreeItem) => {
                const workspaceFolder = await Utils.getWorkspaceFolder(workspaceFolderWorkflowsTreeItem?.workspaceFolder);
                if (workspaceFolder) {
                    const event = await window.showQuickPick(Object.values(Event), {
                        title: 'Select the event to run',
                        placeHolder: 'Event'
                    });

                    if (event) {
                        await act.runEvent(workspaceFolder, event as Event);
                    }
                }
            }),
            commands.registerCommand('githubLocalActions.refreshWorkflows', async () => {
                this.refresh();
            }),
            commands.registerCommand('githubLocalActions.openWorkflow', (item: WorkflowTreeItem) => this.openWorkflow(item)),
            commands.registerCommand('githubLocalActions.openJob', (item: JobTreeItem) => this.openWorkflow(item, item.job.id)),
            commands.registerCommand('githubLocalActions.runWorkflow', async (workflowTreeItem: WorkflowTreeItem) => {
                if (workflowTreeItem) {
                    await act.runWorkflow(workflowTreeItem.workspaceFolder, workflowTreeItem.workflow);
                } else {
                    let errorMessage: string | undefined;

                    const activeTextEditor = window.activeTextEditor;
                    if (activeTextEditor) {
                        const uri = activeTextEditor.document.uri;
                        const fileName = path.parse(uri.fsPath).base;
                        const workflowsDirectory = WorkflowsManager.getWorkflowsDirectory();
                        if (uri.path.match(`.*/${workflowsDirectory}/.*\\.(${WorkflowsManager.yamlExtension}|${WorkflowsManager.ymlExtension})`)) {
                            const workspaceFolder = workspace.getWorkspaceFolder(uri);
                            if (workspaceFolder) {
                                const workflows = await act.workflowsManager.getWorkflows(workspaceFolder);
                                const workflow = workflows.find(workflow => workflow.uri.fsPath === uri.fsPath);
                                if (workflow) {
                                    await act.runWorkflow(workspaceFolder, workflow);
                                } else {
                                    errorMessage = `Workflow not found in workflow directory (${workflowsDirectory}).`;
                                }
                            } else {
                                errorMessage = `${fileName} must be opened in a workspace folder to be executed locally.`;
                            }
                        } else {
                            errorMessage = `${fileName} is not a workflow that can be executed locally.`;
                        }
                    } else {
                        errorMessage = 'No workflow opened to execute locally.';
                    }

                    if (errorMessage) {
                        window.showErrorMessage(errorMessage, 'View Workflows').then(async value => {
                            if (value === 'View Workflows') {
                                await commands.executeCommand('workflows.focus');
                            }
                        });
                    }
                }
            }),
            commands.registerCommand('githubLocalActions.runJob', async (jobTreeItem: JobTreeItem) => {
                await act.runJob(jobTreeItem.workspaceFolder, jobTreeItem.workflow, jobTreeItem.job);
            }),
            commands.registerCommand('githubLocalActions.runWorkflowEvent', async (workflowTreeItem: WorkflowTreeItem) => {
                // Filter to only events that are registered on the workflow
                const registeredEventsOnWorkflow = Object.keys(workflowTreeItem.workflow.yaml.on);

                if (registeredEventsOnWorkflow.length === 0) {
                    window.showErrorMessage(`No events registered on the workflow (${workflowTreeItem.workflow.name}). Add an event to the \`on\` section of the workflow to trigger it.`);
                    return;
                }

                const event = await window.showQuickPick(registeredEventsOnWorkflow, {
                    title: 'Select the event to run',
                    placeHolder: 'Event',
                });

                if (event) {
                    await act.runEvent(workflowTreeItem.workspaceFolder, event as Event, { workflow: workflowTreeItem.workflow });
                }
            }),
            commands.registerCommand('githubLocalActions.runJobEvent', async (jobTreeItem: JobTreeItem) => {
                // Filter to only events that are registered on the job's parent workflow
                const registeredEventsOnJobParentWorkflow = Object.keys(jobTreeItem.workflow.yaml.on);

                if (registeredEventsOnJobParentWorkflow.length === 0) {
                    window.showErrorMessage(`No events registered on the workflow (${jobTreeItem.workflow.name}). Add an event to the \`on\` section of the workflow to trigger it.`);
                    return;
                }

                const event = await window.showQuickPick(registeredEventsOnJobParentWorkflow, {
                    title: 'Select the event to run',
                    placeHolder: 'Event'
                });

                if (event) {
                    await act.runEvent(jobTreeItem.workspaceFolder, event as Event, { workflow: jobTreeItem.workflow, job: jobTreeItem.job });
                }
            })
        );
    }

    private async openWorkflow(item: WorkflowTreeItem | JobTreeItem, jobId?: string) {
        const { uri } = item.workflow;
        try {
            const document = await workspace.openTextDocument(uri);
            let selection: Range | undefined;
            if (jobId !== undefined) {
                // Use the editor buffer so unsaved changes are reflected in the job position.
                const jobs = parseDocument(document.getText()).get('jobs');
                if (isMap(jobs)) {
                    const key = jobs.items.find(({ key }) => isScalar(key) && String(key.value) === jobId)?.key;
                    if (isScalar(key) && key.range) {
                        const position = document.positionAt(key.range[0]);
                        selection = new Range(position, position);
                    }
                }
            }
            await window.showTextDocument(document, { selection });
        } catch (error) {
            try {
                await workspace.fs.stat(uri);
                window.showErrorMessage(`Failed to open workflow. Error: ${error}`);
            } catch {
                window.showErrorMessage(`Workflow ${path.parse(uri.fsPath).base} not found.`);
            }
        }
    }

    refresh(element?: GithubLocalActionsTreeItem) {
        this._onDidChangeTreeData.fire(element);
    }

    getTreeItem(element: GithubLocalActionsTreeItem): GithubLocalActionsTreeItem | Thenable<GithubLocalActionsTreeItem> {
        return element;
    }

    async resolveTreeItem(item: TreeItem, element: GithubLocalActionsTreeItem, token: CancellationToken): Promise<GithubLocalActionsTreeItem> {
        if (element.getToolTip) {
            element.tooltip = await element.getToolTip();
        }

        return element;
    }

    async getChildren(element?: GithubLocalActionsTreeItem): Promise<GithubLocalActionsTreeItem[]> {
        if (element) {
            return element.getChildren();
        } else {
            const items: GithubLocalActionsTreeItem[] = [];
            let noWorkflows: boolean = true;

            const workspaceFolders = workspace.workspaceFolders;
            if (workspaceFolders) {
                if (workspaceFolders.length === 1) {
                    items.push(...await new WorkspaceFolderWorkflowsTreeItem(workspaceFolders[0]).getChildren());

                    const workflows = await act.workflowsManager.getWorkflows(workspaceFolders[0]);
                    if (workflows && workflows.length > 0) {
                        noWorkflows = false;
                    }
                } else if (workspaceFolders.length > 1) {
                    for (const workspaceFolder of workspaceFolders) {
                        items.push(new WorkspaceFolderWorkflowsTreeItem(workspaceFolder));

                        const workflows = await act.workflowsManager.getWorkflows(workspaceFolder);
                        if (workflows && workflows.length > 0) {
                            noWorkflows = false;
                        }
                    }
                }
            }

            await commands.executeCommand('setContext', 'githubLocalActions:noWorkflows', noWorkflows);
            return items;
        }
    }
}