# Invokes the named button inside ONE process's window through Windows UI Automation. It acts only
# on that process's own element tree (never global keyboard or mouse input), so it cannot reach
# another application. Exit status: 0 invoked, 3 no such button.
# Why UI Automation: Chromium shows the HTTPS-First "Continue to site" prompt as a browser-UI
# dialog, not a web page, so it is absent from the DOM, the accessibility tree DevTools exposes
# and screenshots of the page; only the operating system's accessibility API reaches it.
param(
  [Parameter(Mandatory = $true)][int]$ProcId,
  [Parameter(Mandatory = $true)][string]$ButtonName
)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
# The process's windows are found by handle: a search from the desktop's root element asks every
# program with a window, and one that is busy holds the answer back for many seconds.
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class ProcessWindows {
  private delegate bool Visit(IntPtr window, IntPtr unused);
  [DllImport("user32.dll")] private static extern bool EnumWindows(Visit visit, IntPtr unused);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  public static IntPtr[] Of(int wanted) {
    var found = new List<IntPtr>();
    EnumWindows((window, unused) => {
      uint process;
      GetWindowThreadProcessId(window, out process);
      if (process == (uint)wanted && IsWindowVisible(window)) found.Add(window);
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
}
'@
$byName = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $ButtonName)
$isButton = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
$match = New-Object System.Windows.Automation.AndCondition($byName, $isButton)
$handles = [ProcessWindows]::Of($ProcId)
foreach ($handle in $handles) {
  $window = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
  $button = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $match)
  if ($null -ne $button) {
    $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    Write-Output "INVOKED"
    exit 0
  }
}
# Standard error carries the report the caller shows when the button never appears.
[Console]::Error.WriteLine("no button named '$ButtonName' in process $ProcId, which has $($handles.Count) window(s)")
exit 3
