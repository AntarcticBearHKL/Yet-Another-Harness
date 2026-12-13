using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

internal static class Program
{
    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    private const int JobObjectBasicAccountingInformation = 1;
    private const int JobObjectExtendedLimitInformation = 9;
    private const uint STARTF_USESTDHANDLES = 0x00000100;
    private const uint CREATE_SUSPENDED = 0x00000004;
    private const uint CREATE_NO_WINDOW = 0x08000000;
    private const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    private const int STD_INPUT_HANDLE = -10;
    private const int STD_OUTPUT_HANDLE = -11;
    private const int STD_ERROR_HANDLE = -12;
    private const uint INFINITE = 0xFFFFFFFF;

    [StructLayout(LayoutKind.Sequential)]
    private struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_ACCOUNTING_INFORMATION
    {
        public long TotalUserTime;
        public long TotalKernelTime;
        public long ThisPeriodTotalUserTime;
        public long ThisPeriodTotalKernelTime;
        public uint TotalPageFaultCount;
        public uint TotalProcesses;
        public uint ActiveProcesses;
        public uint TotalTerminatedProcesses;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(
        IntPtr hJob,
        int infoClass,
        IntPtr lpInfo,
        uint cbInfo
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryInformationJobObject(
        IntPtr hJob,
        int infoClass,
        out JOBOBJECT_BASIC_ACCOUNTING_INFORMATION info,
        uint cbInfo,
        IntPtr lpReturnLength
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcess(
        string lpApplicationName,
        string lpCommandLine,
        IntPtr lpProcessAttributes,
        IntPtr lpThreadAttributes,
        bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr hThread);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GetStdHandle(int nStdHandle);

    private static string Argument(string[] args, string name)
    {
        for (var i = 0; i < args.Length - 1; i += 1)
        {
            if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase))
            {
                return args[i + 1];
            }
        }
        return "";
    }

    private static int Fail(string message)
    {
        Console.Error.WriteLine("[yah] " + message);
        return 1;
    }

    private static int Main(string[] args)
    {
        var commandBase64 = Argument(args, "--command-base64");
        var cwd = Argument(args, "--cwd");
        if (string.IsNullOrWhiteSpace(commandBase64))
        {
            return Fail("missing --command-base64");
        }
        if (string.IsNullOrWhiteSpace(cwd) || !Directory.Exists(cwd))
        {
            return Fail("working directory does not exist");
        }

        string command;
        try
        {
            command = Encoding.UTF8.GetString(Convert.FromBase64String(commandBase64));
        }
        catch (FormatException)
        {
            return Fail("invalid command payload");
        }

        var tempFile = Path.Combine(
            Path.GetTempPath(),
            "yah-job-" + Guid.NewGuid().ToString("N") + ".cmd"
        );
        try
        {
            File.WriteAllText(
                tempFile,
                "@echo off\r\n" + command + "\r\n",
                new UTF8Encoding(false)
            );

            var job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero)
            {
                return Fail("CreateJobObject failed: " + Marshal.GetLastWin32Error());
            }

            try
            {
                var extended = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
                extended.BasicLimitInformation.LimitFlags =
                    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                var length = Marshal.SizeOf(extended);
                var pointer = Marshal.AllocHGlobal(length);
                try
                {
                    Marshal.StructureToPtr(extended, pointer, false);
                    if (!SetInformationJobObject(
                        job,
                        JobObjectExtendedLimitInformation,
                        pointer,
                        (uint)length
                    ))
                    {
                        return Fail(
                            "SetInformationJobObject failed: "
                                + Marshal.GetLastWin32Error()
                        );
                    }
                }
                finally
                {
                    Marshal.FreeHGlobal(pointer);
                }

                var startup = new STARTUPINFO();
                startup.cb = Marshal.SizeOf(startup);
                startup.dwFlags = (int)STARTF_USESTDHANDLES;
                startup.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
                startup.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
                startup.hStdError = GetStdHandle(STD_ERROR_HANDLE);

                var commandLine = "cmd.exe /d /s /c \"\"" + tempFile + "\"\"";
                PROCESS_INFORMATION process;
                var created = CreateProcess(
                    null,
                    commandLine,
                    IntPtr.Zero,
                    IntPtr.Zero,
                    true,
                    CREATE_SUSPENDED | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT,
                    IntPtr.Zero,
                    cwd,
                    ref startup,
                    out process
                );
                if (!created)
                {
                    return Fail(
                        "CreateProcess failed: " + Marshal.GetLastWin32Error()
                    );
                }

                try
                {
                    if (!AssignProcessToJobObject(job, process.hProcess))
                    {
                        return Fail(
                            "AssignProcessToJobObject failed: "
                                + Marshal.GetLastWin32Error()
                        );
                    }
                    ResumeThread(process.hThread);
                    WaitForSingleObject(process.hProcess, INFINITE);
                    uint exitCode;
                    GetExitCodeProcess(process.hProcess, out exitCode);
                    CloseHandle(process.hThread);
                    CloseHandle(process.hProcess);
                    process.hThread = IntPtr.Zero;
                    process.hProcess = IntPtr.Zero;
                    System.Threading.Thread.Sleep(100);

                    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION accounting;
                    if (QueryInformationJobObject(
                        job,
                        JobObjectBasicAccountingInformation,
                        out accounting,
                        (uint)Marshal.SizeOf(
                            typeof(JOBOBJECT_BASIC_ACCOUNTING_INFORMATION)
                        ),
                        IntPtr.Zero
                    ) && accounting.ActiveProcesses > 0)
                    {
                        Console.Error.WriteLine(
                            "[yah] terminated "
                                + accounting.ActiveProcesses
                                + " lingering process(es); use background_start for long-running services."
                        );
                    }
                    TerminateJobObject(job, 1);
                    return unchecked((int)exitCode);
                }
                finally
                {
                    if (process.hThread != IntPtr.Zero) CloseHandle(process.hThread);
                    if (process.hProcess != IntPtr.Zero) CloseHandle(process.hProcess);
                }
            }
            finally
            {
                CloseHandle(job);
            }
        }
        finally
        {
            try
            {
                File.Delete(tempFile);
            }
            catch
            {
                /* ignore cleanup failure */
            }
        }
    }
}
