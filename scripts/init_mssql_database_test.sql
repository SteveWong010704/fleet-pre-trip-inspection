-- ============================================================================
-- Fleet Pre-Trip Inspection System - TESTING DATABASE SCRIPT
-- Database: FleetInspectionDB_Test (独立测试环境数据库)
-- Target: 192.168.1.215 / SSMS
-- ============================================================================

USE master;
GO

-- 1. 彻底清除旧测试库（如果存在，强制断开所有占用并删除旧测试库）
IF EXISTS (SELECT name FROM sys.databases WHERE name = N'FleetInspectionDB_Test')
BEGIN
    PRINT 'Closing existing active connections and dropping old FleetInspectionDB_Test...';
    ALTER DATABASE FleetInspectionDB_Test SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
    DROP DATABASE FleetInspectionDB_Test;
    PRINT 'Old FleetInspectionDB_Test dropped successfully.';
END
GO

-- 2. 重新创建全新的空白测试数据库
PRINT 'Creating fresh FleetInspectionDB_Test...';
CREATE DATABASE FleetInspectionDB_Test;
GO

USE FleetInspectionDB_Test;
GO

-- ============================================================================
-- TABLE 1: Vehicles (车辆档案表)
-- ============================================================================
CREATE TABLE dbo.Vehicles (
    VehicleNo NVARCHAR(50) NOT NULL,
    [No] INT NULL,
    CardNo NVARCHAR(100) NULL,
    PinNo NVARCHAR(50) NULL,
    Litre DECIMAL(10, 2) NULL,
    LimitRm DECIMAL(10, 2) NULL,
    Area NVARCHAR(50) NULL,
    Branch NVARCHAR(50) NOT NULL,
    CostCenter NVARCHAR(50) NULL,
    Brand NVARCHAR(100) NULL,
    LogoDate NVARCHAR(50) NULL,
    Advertisement NVARCHAR(255) NULL,
    YearOfMade INT NULL,
    Model NVARCHAR(100) NULL,
    EngineNo NVARCHAR(100) NULL,
    ChassisNo NVARCHAR(100) NULL,
    RegistrationDate NVARCHAR(50) NULL,
    TruckCategory NVARCHAR(50) NOT NULL DEFAULT 'Feeder',
    Capacity DECIMAL(10, 2) NULL,
    Permit NVARCHAR(100) NULL DEFAULT 'JPJ',
    TyreSize NVARCHAR(50) NULL,
    BatteryType NVARCHAR(50) NULL,
    Ages INT NULL,
    CurrentStatus NVARCHAR(50) NOT NULL DEFAULT 'Pending Inspection',
    CurrentOdometer INT NOT NULL DEFAULT 0,
    AssignedRoute NVARCHAR(150) NULL,
    LastInspectionDate DATETIME2 NULL,
    LastInspectionCode NVARCHAR(50) NULL,
    LastDriverName NVARCHAR(100) NULL,
    CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    UpdatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_Vehicles PRIMARY KEY CLUSTERED (VehicleNo)
);
GO

CREATE NONCLUSTERED INDEX IX_Vehicles_Branch ON dbo.Vehicles(Branch);
CREATE NONCLUSTERED INDEX IX_Vehicles_Status ON dbo.Vehicles(CurrentStatus);
GO

-- ============================================================================
-- TABLE 2: Drivers (司机/业务员信息表)
-- ============================================================================
CREATE TABLE dbo.Drivers (
    EmployeeId NVARCHAR(50) NOT NULL,
    [No] INT NULL,
    LoginId NVARCHAR(50) NOT NULL,
    [Password] NVARCHAR(255) NOT NULL DEFAULT 'password',
    [Name] NVARCHAR(150) NOT NULL,
    Designation NVARCHAR(50) NOT NULL DEFAULT 'SALESMAN',
    Depot NVARCHAR(50) NOT NULL,
    DepotName NVARCHAR(100) NULL,
    Depots NVARCHAR(500) NULL,                            -- Senior / Executive SPV: all depots, e.g. BL,KL
    LicenseType NVARCHAR(100) NULL,
    Phone NVARCHAR(50) NULL,
    DateCreated NVARCHAR(50) NULL,
    [Status] CHAR(1) NOT NULL DEFAULT 'A',
    AvatarUrl NVARCHAR(500) NULL,
    FailedAttempts INT NOT NULL DEFAULT 0,
    LockedUntil DATETIME2 NULL,
    CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    UpdatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_Drivers PRIMARY KEY CLUSTERED (EmployeeId),
    CONSTRAINT UQ_Drivers_LoginId UNIQUE (LoginId)
);
GO

CREATE NONCLUSTERED INDEX IX_Drivers_Depot ON dbo.Drivers(Depot);
GO

-- ============================================================================
-- TABLE 3: Inspections (出车检查总单 / 放行证表)
-- ============================================================================
CREATE TABLE dbo.Inspections (
    InspectionId NVARCHAR(50) NOT NULL,
    [Timestamp] DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    FormattedDate NVARCHAR(50) NOT NULL,
    DriverId NVARCHAR(50) NULL,
    DriverName NVARCHAR(150) NOT NULL,
    DriverDesignation NVARCHAR(50) NULL,
    DriverDepot NVARCHAR(50) NULL,
    VehicleNo NVARCHAR(50) NOT NULL,
    VehicleBrand NVARCHAR(100) NULL,
    VehicleModel NVARCHAR(100) NULL,
    VehicleBranch NVARCHAR(50) NULL,
    TruckCategory NVARCHAR(50) NULL,
    [Route] NVARCHAR(150) NULL,
    Odometer INT NOT NULL DEFAULT 0,
    FuelLevel INT NOT NULL DEFAULT 100,
    HealthDeclaration BIT NOT NULL DEFAULT 1,
    OverallResult NVARCHAR(20) NOT NULL,
    DefectCount INT NOT NULL DEFAULT 0,
    DefectSummary NVARCHAR(MAX) NULL,
    GpsLat DECIMAL(10, 7) NULL,
    GpsLng DECIMAL(10, 7) NULL,
    GpsAccuracy DECIMAL(10, 2) NULL,
    GpsAddress NVARCHAR(500) NULL,
    DriverDeclUniform BIT NOT NULL DEFAULT 1,
    DriverDeclFit BIT NOT NULL DEFAULT 1,
    DriverDeclSubstanceFree BIT NOT NULL DEFAULT 1,
    DriverDeclScheduleRest BIT NOT NULL DEFAULT 1,
    DriverDeclCargoSafe BIT NOT NULL DEFAULT 1,
    SignatureData NVARCHAR(MAX) NULL,
    RawDataJson NVARCHAR(MAX) NULL,
    CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_Inspections PRIMARY KEY CLUSTERED (InspectionId),
    CONSTRAINT FK_Inspections_Vehicles FOREIGN KEY (VehicleNo) 
        REFERENCES dbo.Vehicles (VehicleNo) ON UPDATE CASCADE,
    CONSTRAINT FK_Inspections_Drivers FOREIGN KEY (DriverId) 
        REFERENCES dbo.Drivers (EmployeeId) ON UPDATE CASCADE ON DELETE SET NULL
);
GO

CREATE NONCLUSTERED INDEX IX_Inspections_VehicleNo ON dbo.Inspections(VehicleNo);
CREATE NONCLUSTERED INDEX IX_Inspections_Timestamp ON dbo.Inspections([Timestamp] DESC);
GO

-- ============================================================================
-- TABLE 4: InspectionItems (10点检验明细子表)
-- ============================================================================
CREATE TABLE dbo.InspectionItems (
    ItemId INT IDENTITY(1,1) NOT NULL,
    InspectionId NVARCHAR(50) NOT NULL,
    ItemKey NVARCHAR(100) NOT NULL,
    Code INT NOT NULL,
    Category NVARCHAR(100) NULL,
    Title NVARCHAR(200) NOT NULL,
    Subtext NVARCHAR(500) NULL,
    [Status] NVARCHAR(20) NOT NULL DEFAULT 'Pass',
    DefectNote NVARCHAR(MAX) NULL,
    PhotoUrl NVARCHAR(MAX) NULL,
    SystemChecksJson NVARCHAR(MAX) NULL,
    CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_InspectionItems PRIMARY KEY CLUSTERED (ItemId),
    CONSTRAINT FK_InspectionItems_Inspections FOREIGN KEY (InspectionId) 
        REFERENCES dbo.Inspections (InspectionId) ON DELETE CASCADE
);
GO

CREATE NONCLUSTERED INDEX IX_InspectionItems_InspectionId ON dbo.InspectionItems(InspectionId);
GO

-- ============================================================================
-- TABLE 5: InspectionPhotos (出车水印照片表)
-- ============================================================================
CREATE TABLE dbo.InspectionPhotos (
    PhotoId INT IDENTITY(1,1) NOT NULL,
    InspectionId NVARCHAR(50) NOT NULL,
    SlotIndex INT NULL,
    SlotName NVARCHAR(100) NULL,
    PhotoUrl NVARCHAR(MAX) NOT NULL,
    IsDefect BIT NOT NULL DEFAULT 0,
    Caption NVARCHAR(255) NULL,
    GpsLat DECIMAL(10, 7) NULL,
    GpsLng DECIMAL(10, 7) NULL,
    GpsAddress NVARCHAR(500) NULL,
    [Timestamp] DATETIME2 NULL,
    CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_InspectionPhotos PRIMARY KEY CLUSTERED (PhotoId),
    CONSTRAINT FK_InspectionPhotos_Inspections FOREIGN KEY (InspectionId) 
        REFERENCES dbo.Inspections (InspectionId) ON DELETE CASCADE
);
GO

-- ============================================================================
-- TABLE 6: AuditLogs (安全审计日志表)
-- ============================================================================
CREATE TABLE dbo.AuditLogs (
    LogId NVARCHAR(50) NOT NULL,
    [Timestamp] DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    EventType NVARCHAR(100) NOT NULL,
    Operator NVARCHAR(150) NOT NULL,
    IpAddress NVARCHAR(50) NULL,
    Details NVARCHAR(MAX) NULL,
    Severity NVARCHAR(20) NOT NULL DEFAULT 'info',
    CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_AuditLogs PRIMARY KEY CLUSTERED (LogId)
);
GO

-- ============================================================================
-- TABLE 7: SystemSettings (系统配置表)
-- ============================================================================
CREATE TABLE dbo.SystemSettings (
    SettingKey NVARCHAR(100) NOT NULL,
    SettingValue NVARCHAR(MAX) NULL,
    UpdatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_SystemSettings PRIMARY KEY CLUSTERED (SettingKey)
);
GO

-- ============================================================================
-- 3. 初始种子数据导入 (用于测试环境)
-- ============================================================================

PRINT 'Seeding initial Vehicles into FleetInspectionDB_Test...';
INSERT INTO dbo.Vehicles (
    VehicleNo, [No], CardNo, PinNo, Litre, LimitRm, Area, Branch, CostCenter, Brand, LogoDate, Advertisement,
    YearOfMade, Model, EngineNo, ChassisNo, RegistrationDate, TruckCategory, Capacity, Permit, TyreSize,
    BatteryType, Ages, CurrentStatus, CurrentOdometer, AssignedRoute
) VALUES
    ('XAA1027', 123, '0000000-000000-000027', '0000', 30.00, 134.00, 'PG01', 'PG', 'PG1200', 'HINO', '3/23/2026', 'Mighty White Enriched 500g', 2023, 'GDY231R-HBMLP3', 'ENGINE-0027', 'CHASSIS-0027', '3/23/2023', 'Feeder', 2280.00, 'JPJ', '195R15C', '95D31L', 3, 'Ready', 58200, 'Route PG-Penang-01'),
    ('XAA1023', 153, '0000000-000000-000023', '0000', 26.00, 116.00, 'SB01', 'SB', 'SB1200', 'HINO', '7/11/2023', 'Black Pepper Chicken Bun', 2023, 'GDY231R-HBMLP3', 'ENGINE-0023', 'CHASSIS-0023', '7/6/2023', 'Feeder', 2280.00, 'JPJ', '195/75R15', '95D31L', 3, 'Pending Inspection', 62400, 'Route SB-Seremban-01'),
    ('XAA1024', 173, '0000000-000000-000024', '0000', 20.00, 89.00, 'IP01', 'IP', 'IP1200', 'Isuzu', '2/16/2023', 'MW Loaf', 2016, 'NKR55UEEH', 'ENGINE-0024', 'CHASSIS-0024', '12/23/2016', 'Small Truck', 2771.00, 'JPJ', '700 x 16', 'N70Z', 10, 'Ready', 195200, 'Route IP-Ipoh-01'),
    ('XAA1025', 240, '0000000-000000-000025', '0000', 24.00, 107.00, 'LN01', 'LN', 'LN1200', 'HINO', '3/25/2026', 'Mighty Slice 6pcs', 2026, 'GDY231R-HBMLP3', 'ENGINE-0025', 'CHASSIS-0025', '3/25/2026', 'Feeder', 2754.00, 'JPJ', '195R15C', '95D31L', 1, 'Ready', 12400, 'Route LN-Lumut-01'),
    ('XAA1026', 360, '0000000-000000-000026', '0000', 23.00, 103.00, 'JB01', 'JB', 'J21200', 'Isuzu', '5/6/2025', 'Mighty Slice', 2013, 'NKR55UEET-B', 'ENGINE-0026', 'CHASSIS-0026', '6/2/2014', 'Small Truck', 2771.00, 'JPJ', '700 x 16', 'N70Z', 13, 'Ready', 241900, 'Route JB-Skudai-01');
GO

PRINT 'Seeding initial Drivers into FleetInspectionDB_Test...';
INSERT INTO dbo.Drivers (
    EmployeeId, [No], LoginId, [Password], [Name], Designation, Depot, DepotName, LicenseType, Phone, DateCreated, [Status], AvatarUrl
) VALUES
    ('SF9001', 1, '9001', 'password', N'DEMO DRIVER 01', 'SALESMAN', 'BL', 'BALAKONG', 'GDL / Class E Heavy', '+60 10-000 0001', '17/1/2026', 'A', 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=120&auto=format&fit=crop&q=80'),
    ('SF9002', 2, '9002', 'password', N'DEMO DRIVER 02', 'SALESMAN', 'BL', 'BALAKONG', 'GDL / Class D & E', '+60 10-000 0002', '12/2/2026', 'A', 'https://images.unsplash.com/photo-1570295999919-56ceb5ecca61?w=120&auto=format&fit=crop&q=80'),
    ('SF9003', 3, '9003', 'password', N'DEMO DRIVER 03', 'SALESMAN', 'BL', 'BALAKONG', 'GDL Rigid Heavy', '+60 10-000 0003', '24/2/2026', 'A', 'https://images.unsplash.com/photo-1527980965255-d3b416303d12?w=120&auto=format&fit=crop&q=80'),
    ('SF9004', 4, '9004', 'password', N'DEMO DRIVER 04', 'SALESMAN', 'BL', 'BALAKONG', 'GDL / Class E', '+60 10-000 0004', '3/3/2026', 'A', 'https://images.unsplash.com/photo-1580489944761-15a19d654956?w=120&auto=format&fit=crop&q=80'),
    ('SNS9005', 5, '9005A', 'password', N'DEMO DRIVER 05', 'SPV', 'BL', 'BALAKONG', 'Lead Supervisor / Class E', '+60 10-000 0005', '3/4/2026', 'A', 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=120&auto=format&fit=crop&q=80'),
    ('SNS9006A', 6, '9006A', 'password', N'DEMO DRIVER 06', 'SPV', 'BL', 'BALAKONG', 'Supervisor GDL', '+60 10-000 0006', '3/4/2026', 'A', 'https://images.unsplash.com/photo-1628157582853-a796fa650a6a?w=120&auto=format&fit=crop&q=80'),
    ('SF9007', 7, '9007', 'password', N'DEMO DRIVER 07', 'SALESMAN', 'BL', 'BALAKONG', 'GDL / Class E Heavy', '+60 10-000 0007', '1/4/2026', 'A', 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=120&auto=format&fit=crop&q=80'),
    ('SKD9008A', 10, '9008A', 'password', N'DEMO DRIVER 08', 'SPV', 'BL', 'BALAKONG', 'Field Supervisor GDL', '+60 10-000 0008', '20/4/2026', 'A', 'https://images.unsplash.com/photo-1472099645785-5658abf4ff4e?w=120&auto=format&fit=crop&q=80'),
    ('SF9009', 19, '9009', 'password', N'DEMO DRIVER 09', 'SALESMAN', 'BL', 'BALAKONG', 'GDL Rigid', '+60 10-000 0009', '4/5/2026', 'A', 'https://images.unsplash.com/photo-1519085360753-af0119f7cbe7?w=120&auto=format&fit=crop&q=80'),
    ('SF9010', 26, '9010', 'password', N'DEMO DRIVER 10', 'SALESMAN', 'BL', 'BALAKONG', 'GDL / Class E Heavy', '+60 10-000 0010', '6/8/2026', 'A', 'https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?w=120&auto=format&fit=crop&q=80'),
    ('KL9011', 27, '9011', 'password', N'DEMO DRIVER 11', 'DRIVER', 'KL', 'KUALA LUMPUR', 'GDL Heavy / Class E', '+60 10-000 0011', '10/1/2026', 'A', 'https://images.unsplash.com/photo-1544005313-94ddf0286df2?w=120&auto=format&fit=crop&q=80'),
    ('KJ9012', 28, '9012', 'password', N'DEMO DRIVER 12', 'DRIVER', 'KJ', 'KELANA JAYA', 'GDL Heavy', '+60 10-000 0012', '15/1/2026', 'A', 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=120&auto=format&fit=crop&q=80');
GO

PRINT '==================================================';
PRINT 'FleetInspectionDB_Test Database Created Successfully!';
PRINT '==================================================';

SELECT 'Vehicles' AS TableName, COUNT(*) AS TotalCount FROM dbo.Vehicles
UNION ALL
SELECT 'Drivers', COUNT(*) FROM dbo.Drivers
UNION ALL
SELECT 'Inspections', COUNT(*) FROM dbo.Inspections;
GO
