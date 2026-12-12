<#
Template (MODULE_CONTRACTS 21.5): register the daily backup in Windows Task Scheduler.
Run it yourself from the OPERATOR account (not the development account, not from an agent).
It only prints the commands unless -Register is given. Edit the paths first.
  powershell -File scripts\ops\install_backup_task.ps1 -RepoPath C:\aibw\repo -BackupDest D:\aibw-backups
#>
param(
  [Parameter(Mandatory = $true)][string]$RepoPath,
  [Parameter(Mandatory = $true)][string]$BackupDest,
  [string]$GitBash = 'C:\Program Files\Git\bin\bash.exe',
  [string]$Time = '03:00',
  [switch]$Register
)
$ErrorActionPreference = 'Stop'
$script = ($RepoPath -replace '\\', '/') + '/scripts/ops/backup.sh'
$dest = ($BackupDest -replace '\\', '/')
# Unattended runs cannot satisfy the interactive PROD guard (terminal + typed phrase): until the user
# decides how to schedule PROD backups, register this task for STAGING and run PROD backups by hand.
$arguments = "-lc `"'$script' --env STAGING --dest '$dest' --execute`""
$action = New-ScheduledTaskAction -Execute $GitBash -Argument $arguments
$trigger = New-ScheduledTaskTrigger -Daily -At $Time
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RunOnlyIfNetworkAvailable:$false
Write-Host "Task: AIBW-Backup  daily $Time  StartWhenAvailable (runs after wake if missed)"
Write-Host "Command: $GitBash $arguments"
if ($Register) {
  Register-ScheduledTask -TaskName 'AIBW-Backup' -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  Write-Host 'Registered.'
} else {
  Write-Host 'Dry run: add -Register to create the task.'
}
