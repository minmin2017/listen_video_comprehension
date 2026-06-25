' Runs the Listen Video Comprehension server with no visible console window,
' then opens the browser once the server has had time to come up.
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = scriptDir

shell.Run "node server.js", 0, False
WScript.Sleep 2500
shell.Run "http://localhost:5800", 1, False
